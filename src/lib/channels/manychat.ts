import "server-only";
import { after } from "next/server";
import { generateText } from "ai";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import type { ChannelDelivery, ManychatConfig } from "@/lib/db/schema";
import type { MediaAssetRow } from "@/lib/media/types";
import type { BotWithVersion } from "@/lib/services/bots";
import { getBotById } from "@/lib/services/bots";
import { getIntegration } from "@/lib/services/integrations";
import { track } from "@/lib/services/analytics";
import { rateLimit } from "@/lib/rate-limit";
import { attachmentsFrom, finishTurn, prepareTurn, type TurnInput, type TurnStep } from "@/lib/chat/engine";
import { absoluteUrl, signedAssetUrl, signToken, unseal } from "@/lib/security";
import { customAlphabet } from "nanoid";

/**
 * ManyChat DM channel (Instagram / Messenger / WhatsApp / Telegram).
 *
 * Inbound: a ManyChat flow "External Request" (or Dynamic Block) POSTs
 *   { subscriber_id, text, first_name?, channel? } to /api/channels/manychat/<botId>
 *   with header Authorization: Bearer <secret>. We reply with Dynamic Block v2 JSON (text +
 *   optional "Continue on web" button) inside ManyChat's ~10s timeout.
 * Outbound: photos/videos render in the background (10s–3min), then are pushed with the ManyChat
 *   API (POST /fb/sending/sendContent) using a signed, expiring media URL — only inside Meta's
 *   24-hour window (measured from the subscriber's last inbound message).
 */
const { channelIdentities } = schema;
const CHANNEL = "manychat";
const WINDOW_MS = 24 * 3600_000;
const userId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 24);

export const manychatInboundSchema = z.object({
  subscriber_id: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1).max(64)),
  text: z.string().trim().min(1).max(2000),
  first_name: z.string().max(80).optional(),
  channel: z.enum(["instagram", "facebook", "whatsapp", "telegram"]).optional(),
});
export type ManychatInbound = z.infer<typeof manychatInboundSchema>;

type McButton = { type: "url"; caption: string; url: string };
type McMessage = { type: "text"; text: string; buttons?: McButton[] } | { type: "image" | "video"; url: string; buttons?: McButton[] };
export type DynamicBlock = { version: "v2"; content: { type?: string; messages: McMessage[]; actions: unknown[]; quick_replies: unknown[] } };

export function dynamicBlock(contentType: ChannelDelivery["contentType"], messages: McMessage[]): DynamicBlock {
  return {
    version: "v2",
    content: {
      // Messenger is ManyChat's default channel; other channels must be named explicitly.
      ...(contentType !== "facebook" ? { type: contentType } : {}),
      messages: messages.slice(0, 10),
      actions: [],
      quick_replies: [],
    },
  };
}

/** Maps a ManyChat subscriber to a SnowBots end user (per bot) so memory, XP and credits carry over. */
export async function resolveSubscriber(botId: string, subscriberId: string, displayName?: string) {
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(channelIdentities)
    .where(and(eq(channelIdentities.channel, CHANNEL), eq(channelIdentities.botId, botId), eq(channelIdentities.externalId, subscriberId)));
  if (existing) {
    await db
      .update(channelIdentities)
      .set({ lastInboundAt: new Date(), displayName: displayName ?? existing.displayName })
      .where(and(eq(channelIdentities.channel, CHANNEL), eq(channelIdentities.botId, botId), eq(channelIdentities.externalId, subscriberId)));
    return { endUserId: existing.endUserId, isNew: false };
  }
  const endUserId = `usr_mc${userId()}`;
  await db
    .insert(channelIdentities)
    .values({ channel: CHANNEL, botId, externalId: subscriberId, endUserId, displayName: displayName ?? null })
    .onConflictDoNothing();
  // Re-read in case a concurrent request won the insert.
  const [row] = await db
    .select()
    .from(channelIdentities)
    .where(and(eq(channelIdentities.channel, CHANNEL), eq(channelIdentities.botId, botId), eq(channelIdentities.externalId, subscriberId)));
  return { endUserId: row?.endUserId ?? endUserId, isNew: true };
}

/** Signed deep link that signs the browser in as this DM user (memory/XP/credits carry over). */
export function webLink(botId: string, endUserId: string, ttlSec = 7 * 24 * 3600) {
  return absoluteUrl(`/api/link?t=${signToken({ u: endUserId, b: botId, exp: Math.floor(Date.now() / 1000) + ttlSec })}`);
}

const NEEDS_WEB = new Set(["insufficient_credits", "daily_limit", "locked_source"]);

/** Handles one inbound DM and returns the Dynamic Block reply. */
export async function handleManychatMessage(
  bot: BotWithVersion,
  inbound: ManychatInbound,
  defaultType: ChannelDelivery["contentType"],
  opts: { timeoutMs?: number } = {},
): Promise<DynamicBlock> {
  const contentType = inbound.channel ?? defaultType;
  if (!(await rateLimit(`mc:${bot.id}:${inbound.subscriber_id}`, { limit: 12, windowMs: 60_000 }))) {
    return dynamicBlock(contentType, [{ type: "text", text: "One sec, catching up on messages! ❄️" }]);
  }
  const { endUserId, isNew } = await resolveSubscriber(bot.id, inbound.subscriber_id, inbound.first_name);
  const delivery: ChannelDelivery = { channel: "manychat", subscriberId: inbound.subscriber_id, contentType };
  const input: TurnInput = { bot, endUserId, message: inbound.text, channel: "manychat", delivery };
  await track(bot.id, endUserId, "channel_message", { channel: CHANNEL, contentType, isNew });

  const turn = await prepareTurn(input);
  if (turn.kind === "static") return dynamicBlock(contentType, [{ type: "text", text: turn.reply }]);

  const result = await generateText({
    model: turn.model,
    system: turn.system,
    temperature: turn.temperature,
    maxTokens: 300,
    tools: turn.tools,
    maxSteps: turn.maxSteps,
    messages: turn.messages,
    abortSignal: AbortSignal.timeout(opts.timeoutMs ?? Number(process.env.MANYCHAT_REPLY_TIMEOUT_MS ?? 8500)),
  });
  const steps: TurnStep[] = result.steps.map((s) => ({
    text: s.text,
    toolResults: s.toolResults.map((r) => ({ toolName: r.toolName, result: r.result })),
  }));
  const finish = () => finishTurn(input, turn, steps);
  try {
    after(finish);
  } catch {
    await finish();
  }

  const text =
    steps
      .map((s) => s.text)
      .join(" ")
      .trim() || (attachmentsFrom(steps).length ? "One sec… 📸" : "…");
  const needsWeb = steps.flatMap((s) => s.toolResults).some((r) => NEEDS_WEB.has((r.result as { reason?: string })?.reason ?? ""));
  const buttons: McButton[] = isNew || needsWeb ? [{ type: "url", caption: needsWeb ? "Open on web 💎" : "Continue on web 💬", url: webLink(bot.id, endUserId) }] : [];
  return dynamicBlock(contentType, [{ type: "text", text: text.slice(0, 1900), ...(buttons.length ? { buttons } : {}) }]);
}

/** Pushes a finished (or failed) DM photo/video to the subscriber via the ManyChat API. */
export async function pushManychatMedia(asset: MediaAssetRow) {
  const delivery = asset.delivery;
  if (!delivery || delivery.channel !== "manychat" || !asset.endUserId) return;
  const db = await getDb();
  const [identity] = await db
    .select()
    .from(channelIdentities)
    .where(and(eq(channelIdentities.channel, CHANNEL), eq(channelIdentities.botId, asset.botId), eq(channelIdentities.externalId, delivery.subscriberId)));
  if (!identity || Date.now() - identity.lastInboundAt.getTime() > WINDOW_MS) {
    await track(asset.botId, asset.endUserId, "channel_push", { channel: CHANNEL, assetId: asset.id, skipped: "outside_24h_window" });
    return;
  }

  let messages: McMessage[];
  if (asset.status === "succeeded") {
    const locked = asset.locked && !asset.unlockedAt;
    const isVideo = Boolean(asset.mimeType?.startsWith("video/"));
    messages = locked
      ? [
          { type: "image", url: signedAssetUrl(asset.id, "preview") },
          { type: "text", text: "🔒 Unlock it to see it clearly 😉", buttons: [{ type: "url", caption: "Unlock 💎", url: webLink(asset.botId, asset.endUserId) }] },
        ]
      : [{ type: isVideo ? "video" : "image", url: signedAssetUrl(asset.id, "full") }];
  } else if (asset.status === "failed" || asset.status === "blocked") {
    messages = [{ type: "text", text: "Hmm, that one didn't come out right 😅 — any credits were refunded." }];
  } else {
    return;
  }

  const integration = await getIntegration(asset.botId, "manychat");
  const apiKey = manychatApiKey(integration.config);
  const content = dynamicBlock(delivery.contentType, messages).content;
  if (!apiKey) {
    // Dev / not configured: record what would have been sent.
    await track(asset.botId, asset.endUserId, "channel_push", { channel: CHANNEL, assetId: asset.id, dryRun: true, payload: { subscriber_id: delivery.subscriberId, content } });
    return;
  }
  const r = await sendManychatContent(apiKey, delivery.subscriberId, content);
  await track(asset.botId, asset.endUserId, "channel_push", { channel: CHANNEL, assetId: asset.id, ok: r.ok, status: r.status, error: r.ok ? undefined : r.error });
}

/** Key used for ManyChat API calls: per-install App Key → creator-pasted API key → platform env key. */
export function manychatApiKey(config: ManychatConfig): string | null {
  return unseal(config.appTokenSealed) ?? unseal(config.apiKeySealed) ?? process.env.MANYCHAT_API_KEY ?? null;
}

const mcBase = () => process.env.MANYCHAT_API_BASE ?? "https://api.manychat.com";

/** POST /fb/sending/sendContent. ManyChat can answer 200 with {"status":"error"}, so check the body too. */
export async function sendManychatContent(apiKey: string, subscriberId: string, content: DynamicBlock["content"]) {
  const res = await fetch(`${mcBase()}/fb/sending/sendContent`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ subscriber_id: /^\d+$/.test(subscriberId) ? Number(subscriberId) : subscriberId, data: { version: "v2", content } }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.text();
  const ok = res.ok && !/"status"\s*:\s*"error"/.test(body);
  if (!ok) console.warn("[manychat] sendContent failed", res.status, body.slice(0, 300));
  return { ok, status: res.status, error: ok ? undefined : body.slice(0, 300) };
}

/** GET /fb/page/getInfo — validates a key and returns the ManyChat account it belongs to. */
export async function manychatPageInfo(apiKey: string): Promise<{ id: string; name: string } | null> {
  const res = await fetch(`${mcBase()}/fb/page/getInfo`, { headers: { Authorization: `Bearer ${apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  const body = (await res.json().catch(() => null)) as { status?: string; data?: { id?: number | string; name?: string } } | null;
  if (!res.ok || body?.status !== "success" || body.data?.id == null) return null;
  return { id: String(body.data.id), name: body.data.name ?? "" };
}

/** ManyChat's {{channel}} values aren't documented consistently; accept the common spellings. */
export function normalizeChannel(raw: string | undefined | null): ChannelDelivery["contentType"] | undefined {
  const v = (raw ?? "").toLowerCase().trim();
  if (["ig", "instagram"].includes(v)) return "instagram";
  if (["fb", "facebook", "messenger"].includes(v)) return "facebook";
  if (["wa", "whatsapp"].includes(v)) return "whatsapp";
  if (["tg", "telegram"].includes(v)) return "telegram";
  return undefined;
}

export async function loadManychatBot(botId: string) {
  const bot = await getBotById(botId);
  if (!bot) return null;
  const integration = await getIntegration(botId, "manychat");
  return { bot, integration };
}
