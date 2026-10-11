import "server-only";
import { generateObject } from "ai";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import type { SocialPostStatus } from "@/lib/db/schema";
import type { MediaAssetRow } from "@/lib/media/types";
import { getBotById } from "@/lib/services/bots";
import { getIntegration } from "@/lib/services/integrations";
import { track } from "@/lib/services/analytics";
import { utilityModel } from "@/lib/ai/router";
import { buildPhotoJob, checkLlmText, getActiveSheet, type PhotoArgs } from "@/lib/media/chat-photo";
import { enqueueMedia } from "@/lib/media/dispatch";
import { assetUrl } from "@/lib/media/jobs";
import { absoluteUrl, unseal } from "@/lib/security";
import { zernioCreatePost } from "./zernio";

/**
 * Persona Social Autopilot (playbook §9): the Art Director plans a week of on-brand posts,
 * generates identity-locked images with the same pipeline as in-chat photos, and schedules them
 * through Zernio — after creator approval (default) or automatically.
 */
const { socialPosts, mediaAssets } = schema;
const AI_DISCLOSURE = "🤖 AI-generated character";

const ideaSchema = z.object({
  posts: z
    .array(
      z.object({
        caption: z.string().max(400).describe("In-character caption, 1-3 short sentences, no hashtags"),
        hashtags: z.array(z.string().max(30)).max(6),
        scene: z.string().max(200).describe("Concrete visual scene for the photo"),
        framing: z.enum(["selfie", "portrait", "full_body"]),
        outfit: z.string().max(150).optional(),
        action: z.string().max(150).optional(),
        mood: z.string().max(60).optional(),
      }),
    )
    .max(14),
});
type Idea = z.infer<typeof ideaSchema>["posts"][number];

const TEMPLATE_IDEAS: Idea[] = [
  { caption: "First snow of the season and I couldn't stay inside ❄️", hashtags: ["firstsnow", "winter"], scene: "snowy mountain trail at golden hour, light snowfall", framing: "selfie", mood: "bright smile" },
  { caption: "Cozy evening plans: cocoa, blanket, good playlist. What are you listening to?", hashtags: ["cozy", "weekendvibes"], scene: "warm cabin living room with fireplace and fairy lights", framing: "portrait", mood: "relaxed" },
  { caption: "Coffee first, adventures later ☕", hashtags: ["coffee", "morning"], scene: "small alpine café window seat, morning light", framing: "portrait", action: "holding a latte" },
  { caption: "Fresh tracks today. Who's coming next time?", hashtags: ["snowboarding", "powderday"], scene: "ski slope with fresh powder and blue sky", framing: "full_body", action: "posing with a snowboard" },
  { caption: "City lights hit different in winter ✨", hashtags: ["citynights", "winterlights"], scene: "downtown street with holiday lights at dusk", framing: "selfie", mood: "playful grin" },
  { caption: "Sunday reset. Tell me one good thing from your week 💙", hashtags: ["sundayreset", "goodvibes"], scene: "bright apartment by a window with plants", framing: "portrait", mood: "soft smile" },
  { caption: "Snowball fight rematch? I'm ready.", hashtags: ["snowday", "fun"], scene: "snowy park with pine trees", framing: "full_body", action: "holding a snowball, laughing" },
];

/** Today's date (YYYY-MM-DD) in a timezone, plus N days. */
function localDate(timezone: string, plusDays: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + plusDays);
  return d.toISOString().slice(0, 10);
}

export function isValidTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

async function draftIdeas(bot: NonNullable<Awaited<ReturnType<typeof getBotById>>>, n: number): Promise<Idea[]> {
  const model = utilityModel();
  if (model) {
    try {
      const { object } = await generateObject({
        maxTokens: 2500,
        model,
        schema: ideaSchema,
        prompt: `You are the social media art director for an AI character named ${bot.name}.
Personality: ${bot.version.persona.personality}
Backstory: ${bot.version.persona.backstory}
Speaking style: ${bot.version.persona.speakingStyle}

Plan ${n} varied Instagram-style photo posts for the coming week (different scenes, framings and moods; seasonally relevant).
Captions are in-character, SFW, engaging (end some with a question to drive comments). Never mention being human; no real people or brands.`,
      });
      if (object.posts.length) return object.posts.slice(0, n);
    } catch (err) {
      console.warn("[autopilot] idea generation failed; using templates", err);
    }
  }
  const offset = Math.floor(Date.now() / (7 * 86_400_000)) % TEMPLATE_IDEAS.length;
  return Array.from({ length: n }, (_, i) => TEMPLATE_IDEAS[(offset + i) % TEMPLATE_IDEAS.length]);
}

export type PlanResult = { ok: true; postIds: string[] } | { ok: false; error: string };

/** Plans and starts rendering the next week of posts for a bot. */
export async function planWeek(botId: string): Promise<PlanResult> {
  const bot = await getBotById(botId);
  if (!bot) return { ok: false, error: "Bot not found." };
  if (bot.contentTier === "mature") return { ok: false, error: "Social autopilot is SFW-only (platform policies)." };
  const sheet = await getActiveSheet(botId);
  if (!sheet?.anchorAssetId) return { ok: false, error: "Activate a character sheet first (Look & images)." };
  const { config } = await getIntegration(botId, "zernio");

  const n = Math.min(14, Math.max(1, config.postsPerWeek));
  const ideas = await draftIdeas(bot, n);
  const db = await getDb();
  const postIds: string[] = [];
  const assetIds: string[] = [];

  for (const [i, idea] of ideas.entries()) {
    if (!(await checkLlmText(bot, [idea.caption, idea.scene, idea.outfit, idea.action, idea.mood]))) continue;
    const brief: PhotoArgs = { scene: idea.scene, framing: idea.framing, outfit: idea.outfit, action: idea.action, mood: idea.mood };
    const job = await buildPhotoJob(bot, sheet, brief);
    const assetId = newId("img");
    const postId = newId("post");
    const day = 1 + Math.floor((i * 7) / n);
    const hour = String(Math.min(23, Math.max(0, config.postHour))).padStart(2, "0");
    await db.insert(mediaAssets).values({
      id: assetId,
      botId,
      sheetId: sheet.id,
      kind: "social_post",
      route: job.route,
      label: idea.framing,
      prompt: job.prompt,
      promptText: job.promptText,
      referenceIds: job.referenceIds,
      aspectRatio: job.aspectRatio,
      seed: Math.floor(Math.random() * 2_000_000_000),
    });
    await db.insert(socialPosts).values({
      id: postId,
      botId,
      status: "generating",
      caption: idea.caption.trim(),
      hashtags: idea.hashtags.map((h) => h.replace(/^#/, "").replace(/\s+/g, "")).filter(Boolean),
      brief,
      mediaAssetId: assetId,
      scheduledLocal: `${localDate(config.timezone, day)}T${hour}:00:00`,
      timezone: config.timezone,
      platforms: config.accounts,
    });
    postIds.push(postId);
    assetIds.push(assetId);
  }
  await enqueueMedia(assetIds);
  await track(botId, null, "social_post_planned", { count: postIds.length });
  return { ok: true, postIds };
}

/** Media job finished: mark the post ready (or failed); auto-schedule when approval is off. */
export async function onSocialAssetSettled(asset: MediaAssetRow) {
  const db = await getDb();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.mediaAssetId, asset.id));
  if (!post || post.status !== "generating") return;
  if (asset.status !== "succeeded") {
    await db.update(socialPosts).set({ status: "failed", error: asset.error ?? "Image generation failed" }).where(eq(socialPosts.id, post.id));
    await track(post.botId, null, "social_post_failed", { postId: post.id, stage: "image" });
    return;
  }
  await db.update(socialPosts).set({ status: "ready", error: null }).where(eq(socialPosts.id, post.id));
  const { config } = await getIntegration(post.botId, "zernio");
  if (!config.approvalMode) await schedulePost(post.id);
}

export function postContent(caption: string, hashtags: string[]) {
  const tags = hashtags.map((h) => `#${h}`).join(" ");
  return [caption, tags, AI_DISCLOSURE].filter(Boolean).join("\n\n");
}

/** Sends a ready post to Zernio (idempotent on the post id). Dry-run when no API key is configured. */
export async function schedulePost(postId: string): Promise<{ ok: true; externalId: string } | { ok: false; error: string }> {
  const db = await getDb();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, postId));
  if (!post) return { ok: false, error: "Post not found." };
  if (post.status === "scheduled" && post.externalId) return { ok: true, externalId: post.externalId };
  if (post.status !== "ready") return { ok: false, error: `Post is ${post.status}.` };
  const [asset] = post.mediaAssetId ? await db.select().from(mediaAssets).where(eq(mediaAssets.id, post.mediaAssetId)) : [];
  const url = asset ? assetUrl(asset) : null;
  if (!url) return { ok: false, error: "Post image is missing." };

  const { config } = await getIntegration(post.botId, "zernio");
  const platforms = post.platforms.length ? post.platforms : config.accounts;
  if (!platforms.length) return fail(post.id, "Add at least one Zernio account (platform:accountId).");

  const apiKey = unseal(config.apiKeySealed) ?? process.env.ZERNIO_API_KEY;
  let externalId: string;
  if (!apiKey) {
    externalId = `dryrun_${post.id}`;
  } else {
    try {
      const out = await zernioCreatePost(
        apiKey,
        {
          content: postContent(post.caption, post.hashtags),
          mediaItems: [{ type: "image", url: absoluteUrl(url) }],
          platforms,
          scheduledFor: post.scheduledLocal,
          timezone: post.timezone,
        },
        post.id,
      );
      externalId = out.id;
    } catch (err) {
      return fail(post.id, err instanceof Error ? err.message : String(err));
    }
  }
  await db.update(socialPosts).set({ status: "scheduled", externalId, error: null, platforms }).where(eq(socialPosts.id, post.id));
  await track(post.botId, null, "social_post_scheduled", { postId: post.id, externalId, dryRun: !apiKey, platforms: platforms.map((p) => p.platform) });
  return { ok: true, externalId };
}

/** Scheduling errors keep the post "ready" so the creator can fix config and retry. */
async function fail(postId: string, error: string) {
  const db = await getDb();
  await db.update(socialPosts).set({ error: error.slice(0, 500) }).where(eq(socialPosts.id, postId));
  return { ok: false as const, error };
}

export async function setPostStatus(postId: string, botId: string, status: Extract<SocialPostStatus, "rejected">) {
  const db = await getDb();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, postId));
  if (!post || post.botId !== botId || post.status === "scheduled") return false;
  await db.update(socialPosts).set({ status }).where(eq(socialPosts.id, postId));
  return true;
}

export async function updateCaption(postId: string, botId: string, caption: string) {
  const db = await getDb();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, postId));
  if (!post || post.botId !== botId || post.status === "scheduled") return false;
  await db.update(socialPosts).set({ caption: caption.slice(0, 400) }).where(eq(socialPosts.id, postId));
  return true;
}

export async function listPosts(botId: string, limit = 30) {
  const db = await getDb();
  const posts = await db.select().from(socialPosts).where(eq(socialPosts.botId, botId)).orderBy(desc(socialPosts.createdAt)).limit(limit);
  const ids = posts.map((p) => p.mediaAssetId).filter((x): x is string => Boolean(x));
  const assets = ids.length ? await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids)) : [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  return posts.map((p) => {
    const a = p.mediaAssetId ? byId.get(p.mediaAssetId) : undefined;
    return { ...p, imageUrl: a ? assetUrl(a) : null, imageStatus: a?.status ?? null };
  });
}
