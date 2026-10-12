import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import type { ChannelDelivery, StructuredPrompt } from "@/lib/db/schema";
import type { BotWithVersion } from "@/lib/services/bots";
import { debit, ensureWelcomeGrant, PHOTO_COST, refund } from "@/lib/services/credits";
import { track } from "@/lib/services/analytics";
import { rateLimit } from "@/lib/rate-limit";
import { imagePromptViolation } from "@/lib/safety/moderation";
import { checkLlmText, getActiveSheet, latestUserImage, type PhotoRequestResult } from "./chat-photo";
import { enqueueVideo } from "./dispatch";
import { loadReferences } from "./jobs";
import { onAssetSettled } from "./settle";
import { storage } from "./storage";
import { ContentModeratedError } from "./providers/types";
import { MOCK_VIDEO_MIME, VIDEO_PROVIDERS, videoChain, type VideoProviderId } from "./providers/video";

const { mediaAssets, bots } = schema;

/** `send_video` tool: animates the most recent photo (never text-to-video — identity drifts). */
export const videoArgsSchema = z.object({
  motion: z
    .string()
    .min(3)
    .max(300)
    .describe("What happens in the 5-second clip, e.g. 'she laughs, brushes snow off her hat and waves at the camera'"),
});
export type VideoArgs = z.infer<typeof videoArgsSchema>;

const VIDEO_TIMEOUT_MS = () => Number(process.env.VIDEO_TIMEOUT_MS ?? 20 * 60_000);

export async function requestVideo(opts: {
  bot: BotWithVersion;
  endUserId: string;
  args: VideoArgs;
  delivery?: ChannelDelivery;
}): Promise<PhotoRequestResult> {
  const { bot, endUserId } = opts;
  const args = videoArgsSchema.parse(opts.args);
  if (bot.contentTier === "mature") return { ok: false, reason: "not_allowed" };

  const sheet = await getActiveSheet(bot.id);
  if (!sheet?.anchorAssetId) return { ok: false, reason: "no_character_sheet" };
  const source = await latestUserImage(bot.id, endUserId);
  if (!source) return { ok: false, reason: "no_photo_to_animate" };
  if (source.locked && !source.unlockedAt) return { ok: false, reason: "locked_source" };
  if (!(await checkLlmText(bot, [args.motion]))) return { ok: false, reason: "not_allowed" };
  if (!(await rateLimit(`video:${endUserId}`, { limit: 3, windowMs: 10 * 60_000 }))) return { ok: false, reason: "rate_limited" };

  // Videos are always paid upfront (a blurred-video paywall would cost a full generation per tease).
  const id = newId("vid");
  const cost = PHOTO_COST.video;
  await ensureWelcomeGrant(endUserId);
  const charge = await debit(endUserId, bot.id, cost, id);
  if (!charge.ok) return { ok: false, reason: "insufficient_credits", balance: charge.balance, cost };

  const premium = bot.version.modelPolicy.tier === "premium";
  const prompt: StructuredPrompt = { ...source.prompt, action: args.motion };
  const promptText = [
    args.motion,
    "Natural, subtle, realistic motion. Keep the exact same person, face, hair, outfit and setting as the first frame.",
    "Handheld phone-camera feel, no cuts, no text.",
  ].join(" ");

  const db = await getDb();
  try {
    await db.insert(mediaAssets).values({
      id,
      botId: bot.id,
      sheetId: sheet.id,
      endUserId,
      kind: "video",
      route: premium ? "video_premium" : "video",
      label: "video",
      prompt,
      promptText,
      referenceIds: [source.id],
      sourceAssetId: source.id,
      aspectRatio: source.aspectRatio,
      durationSec: 5,
      delivery: opts.delivery ?? null,
    });
    await enqueueVideo(id);
  } catch (err) {
    await refund(id);
    throw err;
  }
  await track(bot.id, endUserId, "video_requested", { assetId: id, sourceAssetId: source.id, premium, channel: opts.delivery?.channel ?? "web" });
  return { ok: true, photoId: id, cost, balance: charge.balance, locked: false };
}

type Terminal = "succeeded" | "failed" | "blocked";

async function settle(id: string, patch: Partial<typeof mediaAssets.$inferInsert>): Promise<void> {
  const db = await getDb();
  await db.update(mediaAssets).set({ ...patch, completedAt: new Date() }).where(eq(mediaAssets.id, id));
  const [row] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (row) await onAssetSettled(row);
}

/** Submits a queued video job down the provider chain. Returns "pending" once a provider accepted it. */
export async function submitVideoAsset(id: string): Promise<"pending" | Terminal | "skip"> {
  const db = await getDb();
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (!asset || asset.kind !== "video") return "skip";
  if (asset.status === "running" && asset.providerRequestId) return "pending";
  if (asset.status !== "queued") return "skip";

  const [bot] = await db.select({ contentTier: bots.contentTier }).from(bots).where(eq(bots.id, asset.botId));
  await db.update(mediaAssets).set({ status: "running", attempts: asset.attempts + 1 }).where(eq(mediaAssets.id, id));

  try {
    const violation = imagePromptViolation(asset.promptText);
    if (violation) throw new ContentModeratedError(`SnowBots policy: ${violation}`);
    const [still] = await loadReferences(asset.referenceIds);
    if (!still) throw new Error("Source photo is unavailable");

    const chain = videoChain(bot?.contentTier ?? "standard", asset.route === "video_premium");
    const errors: string[] = [];
    for (const entry of chain) {
      try {
        const handle = await VIDEO_PROVIDERS[entry.provider].submit(
          { prompt: asset.promptText, image: still, durationSec: asset.durationSec === 10 ? 10 : 5, aspectRatio: asset.aspectRatio },
          entry.model,
        );
        await db
          .update(mediaAssets)
          .set({ provider: entry.provider, model: entry.model, providerRequestId: handle })
          .where(eq(mediaAssets.id, id));
        return "pending";
      } catch (err) {
        if (err instanceof ContentModeratedError) throw err;
        errors.push(`${entry.provider}:${entry.model}: ${err instanceof Error ? err.message : String(err)}`);
        console.warn("[video] provider submit failed, falling back", entry, err);
      }
    }
    throw new Error(`All video providers failed — ${errors.join(" | ")}`);
  } catch (err) {
    const blocked = err instanceof ContentModeratedError;
    await settle(id, { status: blocked ? "blocked" : "failed", error: (err instanceof Error ? err.message : String(err)).slice(0, 500) });
    return blocked ? "blocked" : "failed";
  }
}

/** Polls the provider once; on completion persists the clip and settles (refunds on failure). */
export async function checkVideoAsset(id: string): Promise<"pending" | Terminal | "skip"> {
  const db = await getDb();
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (!asset || asset.kind !== "video") return "skip";
  if (asset.status !== "running" || !asset.providerRequestId || !asset.provider) {
    return asset.status === "succeeded" || asset.status === "failed" || asset.status === "blocked" ? asset.status : "pending";
  }

  const provider = VIDEO_PROVIDERS[asset.provider as VideoProviderId];
  const res = provider
    ? await provider.check(asset.providerRequestId, asset.model ?? "").catch((e) => ({ state: "pending" as const, transient: e }))
    : { state: "failed" as const, error: `Unknown video provider ${asset.provider}` };

  if (res.state === "pending") {
    if (Date.now() - asset.createdAt.getTime() > VIDEO_TIMEOUT_MS()) {
      await settle(id, { status: "failed", error: "Video generation timed out" });
      return "failed";
    }
    return "pending";
  }
  if (res.state === "failed") {
    const status = res.moderated ? "blocked" : "failed";
    await settle(id, { status, error: res.error.slice(0, 500) });
    return status;
  }

  // Provider URLs expire: copy bytes to our storage now.
  let bytes = res.bytes;
  let mime = res.mime;
  let ext = "mp4";
  if (mime === MOCK_VIDEO_MIME) {
    const [still] = await loadReferences(asset.referenceIds);
    bytes = still?.bytes ?? new Uint8Array();
    mime = still?.mime ?? "image/jpeg";
    ext = mime.includes("png") ? "png" : "jpg";
  }
  const key = `private/bots/${asset.botId}/video/${asset.id}.${ext}`;
  await storage().put(key, bytes, mime);
  await settle(id, { status: "succeeded", storageKey: key, mimeType: mime, provenance: mime.startsWith("video/") ? null : "mock" });
  return "succeeded";
}
