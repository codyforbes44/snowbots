import "server-only";
import { and, count, desc, eq, gte, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import type { BotWithVersion } from "@/lib/services/bots";
import type { ChannelDelivery, MediaKind, PhotoPricing, StructuredPrompt } from "@/lib/db/schema";
import type { CharacterSheetRow, MediaAssetRow } from "./types";
import { composePrompt, NO_TEXT_RULE } from "./art-director";
import { getReferenceSet } from "./character-sheet";
import { enqueueMedia } from "./dispatch";
import type { RouteKey } from "./router";
import { imagePromptViolation, moderate } from "@/lib/safety/moderation";
import { debit, ensureWelcomeGrant, getBalance, PHOTO_COST, refund } from "@/lib/services/credits";
import { track } from "@/lib/services/analytics";
import { rateLimit } from "@/lib/rate-limit";

const { characterSheets, mediaAssets } = schema;
/** Images a user can receive (and edit / animate / count against the blur-unlock daily cap). */
const USER_IMAGE_KINDS: MediaKind[] = ["chat_photo", "edit"];
/** Everything owner-scoped and served through /api/photos/[id]. */
export const USER_MEDIA_KINDS: MediaKind[] = ["chat_photo", "edit", "video"];

/** Arguments the LLM supplies via the `send_photo` tool. Identity is never LLM-controlled. */
export const photoArgsSchema = z.object({
  scene: z.string().min(2).max(300).describe("Where the photo is taken, concrete and visual (e.g. 'cozy ski lodge by a fireplace at dusk')"),
  framing: z.enum(["selfie", "portrait", "full_body"]).describe("selfie = arm's-length phone selfie; portrait = head and shoulders; full_body = head to toe"),
  outfit: z.string().max(200).optional().describe("What they are wearing; omit to use their signature outfit"),
  action: z.string().max(200).optional().describe("What they are doing / pose"),
  mood: z.string().max(80).optional().describe("Facial expression / mood, e.g. 'playful grin'"),
});
export type PhotoArgs = z.infer<typeof photoArgsSchema>;

/** `edit_photo` tool: edits the most recent photo the bot sent this user. */
export const editArgsSchema = z.object({
  instruction: z
    .string()
    .min(3)
    .max(300)
    .describe("The change to make to the last photo, e.g. 'change the sweater to a red dress' or 'make it nighttime with city lights'"),
});
export type EditArgs = z.infer<typeof editArgsSchema>;

const FRAMING: Record<PhotoArgs["framing"], { shot: string; camera: string; refLabels: string[] }> = {
  selfie: {
    shot: "casual smartphone selfie taken at arm's length, head and upper body in frame",
    camera: "front-facing phone camera, slight high angle, shallow depth of field",
    refLabels: ["front", "smile", "three_quarter_left"],
  },
  portrait: {
    shot: "head-and-shoulders portrait",
    camera: "85mm lens, eye level, sharp focus on the eyes, soft background bokeh",
    refLabels: ["front", "three_quarter_right", "smile"],
  },
  full_body: {
    shot: "full-body shot from head to toe",
    camera: "35mm lens, full figure in frame, eye level",
    refLabels: ["full_body", "front", "three_quarter_left"],
  },
};

export type PhotoFailureReason =
  | "no_character_sheet"
  | "not_allowed"
  | "rate_limited"
  | "insufficient_credits"
  | "daily_limit"
  | "no_photo_to_edit"
  | "no_photo_to_animate"
  | "locked_source";

export type PhotoRequestResult =
  | { ok: true; photoId: string; cost: number; balance: number | null; locked: boolean; unlockCost?: number }
  | { ok: false; reason: PhotoFailureReason; balance?: number; cost?: number };

/** Effective photo pricing for a bot (bot setting → env defaults). */
export function pricingFor(bot: Pick<BotWithVersion, "photoPricing">): Required<PhotoPricing> {
  const p = bot.photoPricing ?? { mode: "pay_per_photo" };
  return {
    mode: p.mode,
    unlockCost: p.unlockCost ?? Number(process.env.PHOTO_UNLOCK_COST ?? 8),
    freePerDay: p.freePerDay ?? Number(process.env.FREE_LOCKED_PHOTOS_PER_DAY ?? 10),
  };
}

export async function getActiveSheet(botId: string) {
  const db = await getDb();
  const [sheet] = await db
    .select()
    .from(characterSheets)
    .where(and(eq(characterSheets.botId, botId), eq(characterSheets.active, true)));
  return sheet ?? null;
}

export async function checkLlmText(bot: Pick<BotWithVersion, "contentTier">, parts: (string | undefined)[]) {
  const text = parts.filter(Boolean).join(". ");
  if (imagePromptViolation(text)) return false;
  return (await moderate(text, bot.contentTier)).allowed;
}

/**
 * Builds the identity-locked structured prompt + reference set for a photo brief.
 * Shared by in-chat photos and the social autopilot so both look like the same person.
 */
export async function buildPhotoJob(bot: BotWithVersion, sheet: CharacterSheetRow, args: PhotoArgs) {
  const db = await getDb();
  const [anchor] = sheet.anchorAssetId ? await db.select().from(mediaAssets).where(eq(mediaAssets.id, sheet.anchorAssetId)) : [];
  const framing = FRAMING[args.framing];
  const prompt: StructuredPrompt = {
    identity: sheet.identityBlock,
    shot: framing.shot,
    outfit: args.outfit?.trim() || anchor?.prompt.outfit,
    action: [args.action, args.mood && `expression: ${args.mood}`].filter(Boolean).join(", ") || undefined,
    scene: args.scene,
    camera: framing.camera,
    lighting: "natural, flattering light that matches the setting",
    style: sheet.styleBlock,
  };
  const referenceIds = await getReferenceSet(bot.id, framing.refLabels, 4);
  const premium = bot.version.modelPolicy.tier === "premium";
  return {
    prompt,
    promptText: composePrompt(prompt, { hasReferences: referenceIds.length > 0 }),
    referenceIds,
    aspectRatio: args.framing === "full_body" ? "2:3" : "4:5",
    route: (premium ? "chat_premium" : "chat_standard") as RouteKey,
    premium,
  };
}

/**
 * Shared path for every user-facing image (new photo or edit):
 * rate limit → pricing (debit now, or free-but-locked) → insert → enqueue (refund on failure).
 */
async function createUserImage(opts: {
  bot: BotWithVersion;
  endUserId: string;
  kind: "chat_photo" | "edit";
  sheetId: string;
  prompt: StructuredPrompt;
  promptText: string;
  referenceIds: string[];
  aspectRatio: string;
  route: RouteKey;
  label: string;
  sourceAssetId?: string;
  payCost: number;
  delivery?: ChannelDelivery;
}): Promise<PhotoRequestResult> {
  const { bot, endUserId } = opts;
  if (!(await rateLimit(`photo:${endUserId}`, { limit: 6, windowMs: 10 * 60_000 }))) return { ok: false, reason: "rate_limited" };

  const pricing = pricingFor(bot);
  const locked = pricing.mode === "blur_unlock";
  const photoId = newId("img");
  const db = await getDb();
  let balance: number | null = null;

  if (locked) {
    // Free to generate, paid to reveal. Cap free generations per user/bot/day to bound provider spend.
    const since = new Date(Date.now() - 24 * 3600_000);
    const [{ n }] = await db
      .select({ n: count() })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.botId, bot.id),
          eq(mediaAssets.endUserId, endUserId),
          inArray(mediaAssets.kind, USER_IMAGE_KINDS),
          gte(mediaAssets.createdAt, since),
        ),
      );
    if (n >= pricing.freePerDay) return { ok: false, reason: "daily_limit" };
  } else {
    await ensureWelcomeGrant(endUserId);
    const charge = await debit(endUserId, bot.id, opts.payCost, photoId);
    if (!charge.ok) return { ok: false, reason: "insufficient_credits", balance: charge.balance, cost: opts.payCost };
    balance = charge.balance;
  }

  // Credits may be taken; any failure before the job is queued must give them back.
  try {
    await db.insert(mediaAssets).values({
      id: photoId,
      botId: bot.id,
      sheetId: opts.sheetId,
      endUserId,
      kind: opts.kind,
      route: opts.route,
      label: opts.label,
      prompt: opts.prompt,
      promptText: opts.promptText,
      referenceIds: opts.referenceIds,
      aspectRatio: opts.aspectRatio,
      seed: Math.floor(Math.random() * 2_000_000_000),
      sourceAssetId: opts.sourceAssetId ?? null,
      locked,
      delivery: opts.delivery ?? null,
    });
    await enqueueMedia([photoId]);
  } catch (err) {
    await refund(photoId);
    throw err;
  }

  return {
    ok: true,
    photoId,
    cost: locked ? 0 : opts.payCost,
    balance,
    locked,
    unlockCost: locked ? pricing.unlockCost : undefined,
  };
}

/** Turns a `send_photo` tool call into a queued, identity-locked image job. */
export async function requestChatPhoto(opts: {
  bot: BotWithVersion;
  endUserId: string;
  args: PhotoArgs;
  delivery?: ChannelDelivery;
}): Promise<PhotoRequestResult> {
  const { bot, endUserId } = opts;
  const args = photoArgsSchema.parse(opts.args);

  const sheet = await getActiveSheet(bot.id);
  if (!sheet || !sheet.anchorAssetId) return { ok: false, reason: "no_character_sheet" };
  if (!(await checkLlmText(bot, [args.scene, args.outfit, args.action, args.mood]))) return { ok: false, reason: "not_allowed" };

  const job = await buildPhotoJob(bot, sheet, args);
  const result = await createUserImage({
    bot,
    endUserId,
    kind: "chat_photo",
    sheetId: sheet.id,
    prompt: job.prompt,
    promptText: job.promptText,
    referenceIds: job.referenceIds,
    aspectRatio: job.aspectRatio,
    route: job.route,
    label: args.framing,
    payCost: job.premium ? PHOTO_COST.premium : PHOTO_COST.standard,
    delivery: opts.delivery,
  });
  if (result.ok) {
    await track(bot.id, endUserId, "photo_requested", {
      assetId: result.photoId,
      framing: args.framing,
      premium: job.premium,
      locked: result.locked,
      channel: opts.delivery?.channel ?? "web",
    });
  }
  return result;
}

/** Most recent finished image the bot sent this user (source for edits and videos). */
export async function latestUserImage(botId: string, endUserId: string) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.botId, botId),
        eq(mediaAssets.endUserId, endUserId),
        inArray(mediaAssets.kind, USER_IMAGE_KINDS),
        eq(mediaAssets.status, "succeeded"),
      ),
    )
    .orderBy(desc(mediaAssets.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Edits the most recent photo this bot sent the user. Reference 1 = the photo to edit,
 * reference 2 = the identity anchor. The edit route leads with FLUX.1 Kontext (uses only the
 * photo; precise local edits) and falls back to / alternates with FLUX.2 multi-reference
 * (uses both). Every result is face-matched against the anchor by the QA gate.
 */
export async function requestPhotoEdit(opts: {
  bot: BotWithVersion;
  endUserId: string;
  args: EditArgs;
  delivery?: ChannelDelivery;
}): Promise<PhotoRequestResult> {
  const { bot, endUserId } = opts;
  const args = editArgsSchema.parse(opts.args);

  const sheet = await getActiveSheet(bot.id);
  if (!sheet || !sheet.anchorAssetId) return { ok: false, reason: "no_character_sheet" };

  const source = await latestUserImage(bot.id, endUserId);
  if (!source) return { ok: false, reason: "no_photo_to_edit" };
  if (source.locked && !source.unlockedAt) return { ok: false, reason: "locked_source" };
  if (!(await checkLlmText(bot, [args.instruction]))) return { ok: false, reason: "not_allowed" };

  const prompt: StructuredPrompt = { ...source.prompt, action: [source.prompt.action, args.instruction].filter(Boolean).join("; ") };
  const promptText = [
    `Edit this photo (the first image): ${args.instruction}.`,
    "Keep the exact same person: identical face, facial features, hairline, hair color, eye color, skin tone and body (any additional image is their identity reference).",
    "Keep the camera angle, framing and everything not mentioned unchanged.",
    `Style: ${sheet.styleBlock}.`,
    NO_TEXT_RULE,
  ].join(" ");

  const result = await createUserImage({
    bot,
    endUserId,
    kind: "edit",
    sheetId: sheet.id,
    prompt,
    promptText,
    referenceIds: [source.id, sheet.anchorAssetId],
    aspectRatio: source.aspectRatio,
    route: "edit",
    label: "edit",
    sourceAssetId: source.id,
    payCost: PHOTO_COST.edit,
    delivery: opts.delivery,
  });
  if (result.ok) {
    await track(bot.id, endUserId, "photo_edit_requested", { assetId: result.photoId, sourceAssetId: source.id, locked: result.locked });
  }
  return result;
}

export type UnlockResult = { ok: true; balance: number } | { ok: false; reason: "not_found" | "not_ready" | "insufficient_credits"; balance?: number; cost?: number };

/** Blur-unlock paywall: pay credits to reveal a locked photo. Idempotent per photo. */
export async function unlockPhoto(id: string, endUserId: string, bot: Pick<BotWithVersion, "photoPricing">): Promise<UnlockResult> {
  const db = await getDb();
  const [row] = await ownedMedia(id, endUserId);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "succeeded") return { ok: false, reason: "not_ready" };
  await ensureWelcomeGrant(endUserId);
  if (!row.locked || row.unlockedAt) {
    return { ok: true, balance: await getBalance(endUserId) };
  }
  const cost = pricingFor(bot).unlockCost;
  const charge = await debit(endUserId, row.botId, cost, id, "photo_unlock");
  if (!charge.ok) return { ok: false, reason: "insufficient_credits", balance: charge.balance, cost };
  await db.update(mediaAssets).set({ unlockedAt: new Date() }).where(eq(mediaAssets.id, id));
  await track(row.botId, endUserId, "photo_unlocked", { assetId: id, cost });
  return { ok: true, balance: charge.balance };
}

async function ownedMedia(id: string, endUserId: string): Promise<MediaAssetRow[]> {
  const db = await getDb();
  return db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, id), inArray(mediaAssets.kind, USER_MEDIA_KINDS), eq(mediaAssets.endUserId, endUserId)));
}

export type PhotoView = {
  id: string;
  kind: MediaAssetRow["kind"];
  status: MediaAssetRow["status"];
  aspectRatio: string;
  locked: boolean;
  url: string | null;
  previewUrl: string | null;
  mimeType: string | null;
  /** Videos: the still the clip was animated from. */
  posterUrl: string | null;
};

/** Owner-scoped status lookup for the chat UI. URLs point at the owner-checked image route. */
export async function getPhotoForUser(id: string, endUserId: string): Promise<PhotoView | null> {
  const [row] = await ownedMedia(id, endUserId);
  if (!row) return null;
  const locked = row.locked && !row.unlockedAt;
  const ready = row.status === "succeeded";
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    aspectRatio: row.aspectRatio,
    locked,
    url: ready && !locked ? `/api/photos/${row.id}/image` : null,
    previewUrl: ready && locked && row.previewKey ? `/api/photos/${row.id}/image?variant=preview` : null,
    mimeType: row.mimeType,
    posterUrl: row.kind === "video" && row.sourceAssetId ? `/api/photos/${row.sourceAssetId}/image` : null,
  };
}

function keyFor(row: MediaAssetRow | undefined, variant: "full" | "preview") {
  if (!row || row.status !== "succeeded") return null;
  if (variant === "preview") return row.previewKey;
  return row.locked && !row.unlockedAt ? null : row.storageKey;
}

/** Resolves the storage key a user may fetch (full only when unlocked). */
export async function photoKeyForUser(id: string, endUserId: string, variant: "full" | "preview"): Promise<string | null> {
  const [row] = await ownedMedia(id, endUserId);
  return keyFor(row, variant);
}

/** Same rules, for requests authorized by a signed link instead of the owner cookie (DM channels). */
export async function photoKeyForSignedLink(id: string, variant: "full" | "preview"): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, id), inArray(mediaAssets.kind, USER_MEDIA_KINDS)));
  return keyFor(row, variant);
}

/** Creator dashboard stats: photo volume drives the "train a LoRA" recommendation (~500/month). */
export async function getPhotoStats(botId: string) {
  const db = await getDb();
  const since = new Date(Date.now() - 30 * 24 * 3600_000);
  const rows = await db
    .select({ kind: mediaAssets.kind, locked: mediaAssets.locked, unlockedAt: mediaAssets.unlockedAt, qa: mediaAssets.qa })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.botId, botId), inArray(mediaAssets.kind, USER_MEDIA_KINDS), gte(mediaAssets.createdAt, since)));
  return {
    last30Days: rows.filter((r) => r.kind !== "video").length,
    edits: rows.filter((r) => r.kind === "edit").length,
    videos: rows.filter((r) => r.kind === "video").length,
    locked: rows.filter((r) => r.locked).length,
    unlocked: rows.filter((r) => r.locked && r.unlockedAt).length,
    ...qaStats(rows.map((r) => r.qa)),
  };
}

/** Avg vision-QA score, face match, and how often the gate had to regenerate (null when nothing was graded). */
function qaStats(grades: (MediaAssetRow["qa"])[]) {
  const graded = grades.filter((g): g is NonNullable<typeof g> => Boolean(g));
  const empty = { qaGraded: 0, qaAvg: null as number | null, qaRetried: 0, qaFailed: 0, faceAvg: null as number | null, faceChecked: 0, faceFailed: 0, bestOf: 0 };
  if (!graded.length) return empty;
  const faces = graded.filter((g) => g.identity != null);
  const avg = (xs: number[]) => Math.round((xs.reduce((n, x) => n + x, 0) / xs.length) * 10) / 10;
  return {
    qaGraded: graded.length,
    qaAvg: avg(graded.map((g) => g.score)),
    qaRetried: graded.filter((g) => g.tries > (g.candidates ?? 1)).length,
    qaFailed: graded.filter((g) => !g.pass).length,
    faceAvg: faces.length ? avg(faces.map((g) => g.identity!)) : null,
    faceChecked: faces.length,
    faceFailed: faces.filter((g) => g.sameIdentity === false).length,
    bestOf: graded.filter((g) => (g.candidates ?? 1) > 1).length,
  };
}

/** True if the asset belongs to a Mature bot (served only to age-verified owners, never via shared links). */
export async function isMatureAsset(id: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db
    .select({ tier: schema.bots.contentTier })
    .from(mediaAssets)
    .innerJoin(schema.bots, eq(schema.bots.id, mediaAssets.botId))
    .where(eq(mediaAssets.id, id));
  return row?.tier === "mature";
}
