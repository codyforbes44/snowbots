import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";

const { events, conversations, messages } = schema;

export type EventType =
  | "chat_opened"
  | "content_tier_changed"
  | "message_sent"
  | "message_blocked"
  | "level_up"
  | "paywall_viewed"
  | "checkout_started"
  | "subscription_started"
  | "photo_requested"
  | "photo_delivered"
  | "photo_failed"
  | "photo_edit_requested"
  | "photo_unlocked"
  | "lora_training_started"
  | "lora_training_finished"
  | "video_requested"
  | "video_delivered"
  | "video_failed"
  | "channel_message"
  | "channel_push"
  | "social_post_planned"
  | "social_post_scheduled"
  | "social_post_failed"
  | "persona_imported";

/** First-party event log. Mirror to PostHog via POSTHOG_KEY in Phase 1 for funnels/A-B tests. */
export async function track(botId: string, endUserId: string | null, type: EventType, props: Record<string, unknown> = {}) {
  try {
    const db = await getDb();
    await db.insert(events).values({ id: newId("evt"), botId, endUserId, type, props });
  } catch (err) {
    console.warn("[analytics] failed to track", type, err);
  }
}

export type BotStats = {
  users: number;
  conversations: number;
  messages: number;
  blocked: number;
  activeUsers7d: number;
  avgMessagesPerUser: number;
};

export async function getBotStats(botId: string): Promise<BotStats> {
  const db = await getDb();
  const since = new Date(Date.now() - 7 * 86_400_000);

  const [conv] = await db
    .select({
      conversations: sql<number>`count(*)::int`,
      users: sql<number>`count(distinct ${conversations.endUserId})::int`,
    })
    .from(conversations)
    .where(eq(conversations.botId, botId));

  const [msg] = await db
    .select({ messages: sql<number>`count(*)::int` })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(and(eq(conversations.botId, botId), eq(messages.role, "user")));

  const [blocked] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(and(eq(events.botId, botId), eq(events.type, "message_blocked")));

  const [active] = await db
    .select({ n: sql<number>`count(distinct ${events.endUserId})::int` })
    .from(events)
    .where(and(eq(events.botId, botId), eq(events.type, "message_sent"), gte(events.createdAt, since)));

  return {
    users: conv.users,
    conversations: conv.conversations,
    messages: msg.messages,
    blocked: blocked.n,
    activeUsers7d: active.n,
    avgMessagesPerUser: conv.users ? Math.round((msg.messages / conv.users) * 10) / 10 : 0,
  };
}

/** Daily user-message counts for the last N days (for sparkline charts). */
export async function getDailyMessages(botId: string, days = 14) {
  const db = await getDb();
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${events.createdAt}), 'YYYY-MM-DD')`,
      n: sql<number>`count(*)::int`,
    })
    .from(events)
    .where(and(eq(events.botId, botId), eq(events.type, "message_sent"), gte(events.createdAt, since)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const map = new Map(rows.map((r) => [r.day, r.n]));
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day: d, n: map.get(d) ?? 0 };
  });
}

/** Event count for a bot over the last N days (dashboard KPIs). */
export async function countEvents(botId: string, type: EventType, days = 30): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(and(eq(events.botId, botId), eq(events.type, type), gte(events.createdAt, new Date(Date.now() - days * 86_400_000))));
  return row?.n ?? 0;
}
