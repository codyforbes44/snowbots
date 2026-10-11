import "server-only";
import { matureReadiness } from "@/lib/safety/age";
import { and, asc, desc, eq, max, ne } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import type { MediaAssetRow, CharacterSheetRow } from "./types";
import { assetUrl } from "./jobs";
import { composePrompt, draftIdentity, sheetPrompt, SHEET_SHOTS, DEFAULT_STYLE_BLOCK } from "./art-director";
import { imagePromptViolation } from "@/lib/safety/moderation";
import { getBotById, updateBotMeta } from "@/lib/services/bots";

const { characterSheets, mediaAssets } = schema;

const ANCHOR_CANDIDATES = 4;
const MIN_APPROVED_REFS = 4;
const randomSeed = () => Math.floor(Math.random() * 2_000_000_000);

/**
 * Character sheet lifecycle (playbook §2):
 *  1. anchoring        – N text-to-image "front" candidates from the identity block (FLUX.2 [max])
 *  2. awaiting_anchor  – creator picks the face
 *  3. expanding        – remaining angles/expressions generated WITH the anchor as reference
 *  4. ready            – creator approves refs, activates the sheet (sets avatar)
 */
export async function startSheet(botId: string, lookDescription: string | undefined) {
  const bot = await getBotById(botId);
  if (!bot) throw new Error("Bot not found");
  if (bot.contentTier === "mature" && !matureReadiness().images) throw new Error("Mature image pipeline is not enabled yet.");

  if (lookDescription) {
    const v = imagePromptViolation(lookDescription);
    if (v) throw new Error("That description isn't allowed. Characters must be clearly adult (25+).");
  }

  const { identityBlock, signatureOutfit } = await draftIdentity({
    name: bot.name,
    persona: bot.version.persona,
    lookDescription,
  });
  if (imagePromptViolation(identityBlock)) throw new Error("Generated identity failed safety checks; try a different description.");

  const db = await getDb();
  const [{ latest }] = await db
    .select({ latest: max(characterSheets.version) })
    .from(characterSheets)
    .where(eq(characterSheets.botId, botId));

  const sheetId = newId("sheet");
  await db.insert(characterSheets).values({
    id: sheetId,
    botId,
    version: (latest ?? 0) + 1,
    identityBlock: `${identityBlock}`,
    styleBlock: DEFAULT_STYLE_BLOCK,
    status: "anchoring",
  });

  const front = SHEET_SHOTS[0];
  const prompt = sheetPrompt(identityBlock, DEFAULT_STYLE_BLOCK, signatureOutfit, front);
  const ids = Array.from({ length: ANCHOR_CANDIDATES }, () => newId("img"));
  await db.insert(mediaAssets).values(
    ids.map((id) => ({
      id,
      botId,
      sheetId,
      kind: "anchor_candidate" as const,
      label: front.label,
      prompt,
      promptText: composePrompt(prompt, { hasReferences: false }),
      aspectRatio: front.aspect,
      seed: randomSeed(),
    })),
  );
  return { sheetId, assetIds: ids };
}

/** Creator picked the face. Generate every other angle/expression using it as the identity reference. */
export async function chooseAnchor(sheetId: string, anchorAssetId: string) {
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  const [anchor] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, anchorAssetId));
  if (!sheet || !anchor || anchor.sheetId !== sheetId || anchor.status !== "succeeded") {
    throw new Error("Invalid anchor selection");
  }

  await db.update(mediaAssets).set({ approved: true, kind: "sheet_ref" }).where(eq(mediaAssets.id, anchorAssetId));
  await db.update(characterSheets).set({ anchorAssetId, status: "expanding" }).where(eq(characterSheets.id, sheetId));

  const outfit = anchor.prompt.outfit ?? "";
  const ids: string[] = [];
  const rows = SHEET_SHOTS.slice(1).map((shot) => {
    const id = newId("img");
    ids.push(id);
    const prompt = sheetPrompt(sheet.identityBlock, sheet.styleBlock, outfit, shot);
    return {
      id,
      botId: sheet.botId,
      sheetId,
      kind: "sheet_ref" as const,
      label: shot.label,
      prompt,
      promptText: composePrompt(prompt, { hasReferences: true }),
      referenceIds: [anchorAssetId],
      aspectRatio: shot.aspect,
      seed: randomSeed(),
    };
  });
  await db.insert(mediaAssets).values(rows);
  return ids;
}

/** Re-roll one image with a fresh seed (same prompt + references). */
export async function regenerateAsset(assetId: string) {
  const db = await getDb();
  const [a] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
  if (!a) throw new Error("Asset not found");
  await db
    .update(mediaAssets)
    .set({ status: "queued", approved: false, seed: randomSeed(), storageKey: null, error: null, completedAt: null })
    .where(eq(mediaAssets.id, assetId));
  return a.sheetId;
}

export async function setApproval(assetId: string, approved: boolean) {
  const db = await getDb();
  await db.update(mediaAssets).set({ approved }).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.status, "succeeded")));
}

/** Makes this sheet the bot's identity source and uses the anchor as the avatar. */
export async function activateSheet(sheetId: string) {
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (!sheet || sheet.status !== "ready") throw new Error("Sheet is not ready yet");
  const approved = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.sheetId, sheetId), eq(mediaAssets.kind, "sheet_ref"), eq(mediaAssets.approved, true)));
  if (approved.length < MIN_APPROVED_REFS) {
    throw new Error(`Approve at least ${MIN_APPROVED_REFS} reference images for reliable consistency.`);
  }

  await db.update(characterSheets).set({ active: false }).where(and(eq(characterSheets.botId, sheet.botId), ne(characterSheets.id, sheetId)));
  await db.update(characterSheets).set({ active: true }).where(eq(characterSheets.id, sheetId));

  const anchor = approved.find((a) => a.id === sheet.anchorAssetId) ?? approved[0];
  const url = assetUrl(anchor);
  if (url) await updateBotMeta(sheet.botId, { avatarUrl: url });
}

export async function setAvatarFromAsset(botId: string, assetId: string) {
  const db = await getDb();
  const [a] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
  if (!a || a.botId !== botId || a.status !== "succeeded") throw new Error("Invalid image");
  const url = assetUrl(a);
  if (url) await updateBotMeta(botId, { avatarUrl: url });
}

/** Called after every job settles: advances the sheet state machine. */
export async function onSheetAssetSettled(asset: MediaAssetRow) {
  if (!asset.sheetId) return;
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, asset.sheetId));
  if (!sheet) return;
  const assets = await db.select().from(mediaAssets).where(eq(mediaAssets.sheetId, sheet.id));
  const pending = (kind: string) => assets.some((a) => a.kind === kind && (a.status === "queued" || a.status === "running"));

  if (sheet.status === "anchoring" && !pending("anchor_candidate")) {
    const anySucceeded = assets.some((a) => a.kind === "anchor_candidate" && a.status === "succeeded");
    await db
      .update(characterSheets)
      .set({ status: anySucceeded ? "awaiting_anchor" : "failed" })
      .where(eq(characterSheets.id, sheet.id));
  }
  if (sheet.status === "expanding" && !pending("sheet_ref")) {
    await db.update(characterSheets).set({ status: "ready" }).where(eq(characterSheets.id, sheet.id));
    // Auto-approve successful refs; the creator can un-approve any that drifted.
    await db
      .update(mediaAssets)
      .set({ approved: true })
      .where(and(eq(mediaAssets.sheetId, sheet.id), eq(mediaAssets.kind, "sheet_ref"), eq(mediaAssets.status, "succeeded")));
  }
}

/** After a regenerate on a ready sheet, re-open it so the state machine can settle again. */
export async function reopenSheetForRegeneration(sheetId: string) {
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (sheet?.status === "ready") await db.update(characterSheets).set({ status: "expanding" }).where(eq(characterSheets.id, sheetId));
}

export type SheetView = CharacterSheetRow & {
  assets: (MediaAssetRow & { url: string | null })[];
};

export async function listSheets(botId: string): Promise<SheetView[]> {
  const db = await getDb();
  const sheets = await db.select().from(characterSheets).where(eq(characterSheets.botId, botId)).orderBy(desc(characterSheets.version));
  if (!sheets.length) return [];
  const assets = await db.select().from(mediaAssets).where(eq(mediaAssets.botId, botId)).orderBy(asc(mediaAssets.createdAt));
  return sheets.map((s) => ({
    ...s,
    assets: assets.filter((a) => a.sheetId === s.id).map((a) => ({ ...a, url: assetUrl(a) })),
  }));
}

/**
 * Picks the best references for a new image (used by Phase B `send_photo`):
 * anchor first, then approved refs whose label best matches the requested framing.
 */
export async function getReferenceSet(botId: string, preferLabels: string[] = [], limit = 4): Promise<string[]> {
  const db = await getDb();
  const [sheet] = await db
    .select()
    .from(characterSheets)
    .where(and(eq(characterSheets.botId, botId), eq(characterSheets.active, true)));
  if (!sheet) return [];
  const refs = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.sheetId, sheet.id), eq(mediaAssets.kind, "sheet_ref"), eq(mediaAssets.approved, true)));
  const score = (a: MediaAssetRow) =>
    (a.id === sheet.anchorAssetId ? 100 : 0) + (preferLabels.includes(a.label ?? "") ? 10 : 0);
  return refs.sort((a, b) => score(b) - score(a)).slice(0, limit).map((a) => a.id);
}
