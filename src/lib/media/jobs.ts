import "server-only";
import { eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { ContentTier, MediaAssetRow } from "./types";
import { chainFor, generateWithFallback, isMediaMockMode, routeKeyFor, type RouteKey } from "./router";
import { storage } from "./storage";
import { ContentModeratedError, type AspectRatio, type GenerateRequest, type ReferenceImage } from "./providers/types";
import { blurPreview, finalizeImage } from "./postprocess";
import { imagePromptViolation } from "@/lib/safety/moderation";
import type { ImageQa } from "@/lib/db/schema";
import { bestOfFor, betterQa, gradeImage, graderAvailable, qaSettings, shouldQa } from "./qa";
import { checkMatureImage } from "@/lib/safety/mature-image";

const { mediaAssets, bots, characterSheets } = schema;

/** User-scoped media (chat photos, edits) lives under `private/` and is only served via owner-checked routes. */
export const isPrivateKind = (kind: MediaAssetRow["kind"]) => kind === "chat_photo" || kind === "edit";

/** MEDIA_UPSCALE = premium (default) | all | off. Social posts are always upscaled unless off. */
function shouldUpscale(asset: MediaAssetRow) {
  const mode = process.env.MEDIA_UPSCALE ?? "premium";
  if (mode === "off") return false;
  if (asset.kind === "social_post") return true;
  if (!isPrivateKind(asset.kind)) return false;
  return mode === "all" || asset.route === "chat_premium";
}

/**
 * Executes one queued media job: generate (provider chain, LoRA-aware) → post-process
 * (upscale, provenance) → store → optional blurred preview. Runs inside an Inngest step when
 * configured, otherwise in-process via `after()` (see dispatch.ts).
 */
export async function runAsset(assetId: string, onSettled?: (asset: MediaAssetRow) => Promise<void>) {
  const db = await getDb();
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
  if (!asset || (asset.status !== "queued" && asset.status !== "failed")) return;

  const [bot] = await db.select({ contentTier: bots.contentTier }).from(bots).where(eq(bots.id, asset.botId));
  const tier: ContentTier = bot?.contentTier ?? "standard";

  await db
    .update(mediaAssets)
    .set({ status: "running", attempts: asset.attempts + 1, error: null })
    .where(eq(mediaAssets.id, assetId));

  let final: Partial<MediaAssetRow>;
  try {
    const violation = imagePromptViolation(asset.promptText);
    if (violation) throw new ContentModeratedError(`SnowBots policy: ${violation}`);

    const route = (asset.route as RouteKey | null) ?? routeKeyFor(asset.kind);
    const lora = route !== "sheet" ? await loraFor(asset.sheetId) : undefined;
    const chain = chainFor(route, tier, { lora: Boolean(lora) });
    const references = await loadReferences(asset.referenceIds);
    const request: GenerateRequest = {
      prompt: asset.promptText,
      references,
      aspectRatio: asset.aspectRatio as AspectRatio,
      seed: asset.seed ?? undefined,
      label: asset.label ?? asset.kind,
      lora,
    };
    const graded = shouldQa(asset.kind, tier, chain[0]?.provider ?? "mock");
    // Best-of-N only makes sense when a grader can pick the winner.
    const n = graded && graderAvailable() ? bestOfFor(route) : 1;
    const anchor = graded ? await loadAnchor(asset.sheetId, asset.id) : undefined;
    const grade = (img: { bytes: Uint8Array; mime: string }) =>
      gradeImage({ bytes: img.bytes, mime: img.mime, promptText: asset.promptText, reference: anchor });
    const freshSeed = () => Math.floor(Math.random() * 2_000_000_000);

    // Round 1: N candidates in parallel (distinct seeds; edits alternate Kontext / FLUX.2).
    const settled = await Promise.allSettled(
      Array.from({ length: n }, (_, i) =>
        generateWithFallback(attemptChain(chain, route, i), { ...request, seed: i === 0 ? request.seed : freshSeed() }),
      ),
    );
    const moderated = settled.find((s) => s.status === "rejected" && s.reason instanceof ContentModeratedError);
    if (moderated) throw (moderated as PromiseRejectedResult).reason;
    const outputs = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    if (!outputs.length) throw (settled[0] as PromiseRejectedResult).reason;
    let spent: number | null = null;
    const addCost = (c?: number) => {
      if (c != null) spent = (spent ?? 0) + c;
    };
    outputs.forEach((o) => addCost(o.costCredits));

    let result = outputs[0];
    let qa: ImageQa | null = null;
    let tries = outputs.length;
    if (graded) {
      const grades = await Promise.all(outputs.map(grade));
      if (grades.some((g) => g && !g.appearsAdult)) throw new ContentModeratedError("SnowBots policy: subject may not appear to be an adult");
      grades.forEach((g, i) => {
        if (g && (!qa || betterQa(g, qa))) {
          qa = g;
          result = outputs[i];
        }
      });

      // Retry round(s): regenerate while the best image still fails the gate.
      const { retries } = qaSettings();
      for (let r = 0; qa && !(qa as ImageQa).pass && r < retries; r++) {
        let retry: typeof result;
        try {
          retry = await generateWithFallback(attemptChain(chain, route, tries), { ...request, seed: freshSeed() });
        } catch (e) {
          if (e instanceof ContentModeratedError) throw e;
          console.warn("[media-qa] retry generation failed; keeping best so far", assetId, e instanceof Error ? e.message : e);
          break;
        }
        tries++;
        addCost(retry.costCredits);
        const next = await grade(retry);
        if (next && !next.appearsAdult) throw new ContentModeratedError("SnowBots policy: subject may not appear to be an adult");
        if (!next) break;
        if (betterQa(next, qa)) {
          result = retry;
          qa = next;
        }
      }
      const best = qa as ImageQa | null;
      if (best) {
        best.tries = tries;
        best.candidates = n;
        console.log("[media-qa]", assetId, { score: best.score, identity: best.identity, pass: best.pass, tries, candidates: n, issues: best.issues });
      }
    }

    // Mature outputs: image-level age/CSAM moderation by a dedicated vendor (fails closed).
    if (tier === "mature") {
      const verdict = await checkMatureImage(result.bytes, result.mime);
      if (!verdict.allowed) throw new ContentModeratedError(`SnowBots policy: ${verdict.reason ?? "image failed Mature moderation"}`);
    }

    // Provider URLs are short-lived: post-process and persist bytes to our storage immediately.
    const img = await finalizeImage({ bytes: result.bytes, mime: result.mime, model: result.model, upscale: shouldUpscale(asset) });
    const prefix = isPrivateKind(asset.kind) ? "private/" : "";
    const key = `${prefix}bots/${asset.botId}/${asset.kind}/${asset.id}.jpg`;
    await storage().put(key, img.bytes, img.mime);

    let previewKey: string | null = null;
    if (asset.locked) {
      previewKey = `${prefix}bots/${asset.botId}/${asset.kind}/${asset.id}-preview.jpg`;
      await storage().put(previewKey, await blurPreview(img.bytes), "image/jpeg");
    }

    final = {
      status: "succeeded",
      provider: result.provider,
      model: result.model,
      providerRequestId: result.providerRequestId ?? null,
      seed: result.seed ?? asset.seed,
      storageKey: key,
      previewKey,
      mimeType: img.mime,
      width: img.width ?? result.width ?? null,
      height: img.height ?? result.height ?? null,
      upscaled: img.upscaled,
      provenance: img.provenance,
      // Provider spend across all QA attempts (we absorb retries; the user is charged once).
      costCredits: spent != null ? Math.round(spent * 100) : null,
      qa,
      completedAt: new Date(),
    };
  } catch (err) {
    const moderated = err instanceof ContentModeratedError;
    console.error("[media] job failed", assetId, err);
    final = {
      status: moderated ? "blocked" : "failed",
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      completedAt: new Date(),
    };
  }

  await db.update(mediaAssets).set(final).where(eq(mediaAssets.id, assetId));
  if (onSettled) {
    const [settled] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
    if (settled) await onSettled(settled);
  }
}

/** Runs jobs with bounded concurrency (provider rate limits + memory). */
export async function runAssets(ids: string[], onSettled?: (asset: MediaAssetRow) => Promise<void>, concurrency = 3) {
  const queue = [...ids];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const id = queue.shift()!;
      await runAsset(id, onSettled).catch((e) => console.error("[media] worker error", e));
    }
  });
  await Promise.all(workers);
}

/**
 * Chain for the i-th attempt. Edits alternate model families: even attempts lead with FLUX.1
 * Kontext (precise local edits that keep the rest of the photo), odd attempts lead with FLUX.2
 * multi-reference (re-renders with the identity anchor). The grader keeps whichever wins.
 */
export function attemptChain<T extends { model: string }>(chain: T[], route: string, attempt: number): T[] {
  if (route !== "edit" || attempt % 2 === 0) return chain;
  const kontext = chain.filter((e) => e.model.includes("kontext"));
  if (!kontext.length || kontext.length === chain.length) return chain;
  return [...chain.filter((e) => !e.model.includes("kontext")), ...kontext];
}

/** The character's approved anchor portrait (face-match reference), unless it's this very asset or a dev placeholder. */
async function loadAnchor(sheetId: string | null, assetId: string): Promise<ReferenceImage | undefined> {
  if (!sheetId) return undefined;
  const db = await getDb();
  const [sheet] = await db.select({ anchorAssetId: characterSheets.anchorAssetId }).from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (!sheet?.anchorAssetId || sheet.anchorAssetId === assetId) return undefined;
  const [ref] = await loadReferences([sheet.anchorAssetId]);
  return ref;
}

async function loraFor(sheetId: string | null): Promise<GenerateRequest["lora"]> {
  if (!sheetId) return undefined;
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (sheet?.loraStatus !== "ready" || !sheet.loraUrl || !sheet.loraTrigger) return undefined;
  return { url: sheet.loraUrl, trigger: sheet.loraTrigger, scale: Number(process.env.FAL_LORA_SCALE ?? 1) };
}

export async function loadReferences(ids: string[]): Promise<ReferenceImage[]> {
  if (!ids.length) return [];
  const db = await getDb();
  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Dev placeholders must never be sent to real providers as identity references.
  const skipMock = !isMediaMockMode();
  const refs: ReferenceImage[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row?.storageKey || (skipMock && row.provider === "mock")) continue;
    const obj = await storage().get(row.storageKey);
    if (obj && obj.contentType !== "image/svg+xml") refs.push({ bytes: obj.body, mime: obj.contentType });
  }
  return refs;
}

/** Public URL for non-private assets (sheet refs, avatars). Private assets are served by /api/photos/[id]/image. */
export function assetUrl(asset: Pick<MediaAssetRow, "storageKey">): string | null {
  if (!asset.storageKey || asset.storageKey.startsWith("private/")) return null;
  return storage().publicUrl(asset.storageKey);
}
