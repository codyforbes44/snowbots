import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";

const { conversations, messages, endUsers } = schema;

export async function ensureEndUser(id: string) {
  const db = await getDb();
  await db.insert(endUsers).values({ id }).onConflictDoNothing();
}

/** Returns the user's most recent conversation with a bot, creating one if needed. */
export async function getOrCreateConversation(botId: string, endUserId: string) {
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.botId, botId), eq(conversations.endUserId, endUserId)))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  if (existing) return existing;

  const row = { id: newId("conv"), botId, endUserId };
  await db.insert(conversations).values(row);
  return { ...row, createdAt: new Date(), updatedAt: new Date() };
}

export async function getHistory(conversationId: string, limit = 50) {
  const db = await getDb();
  const rows = await db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      attachments: messages.attachments,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  return rows.reverse();
}

export async function appendMessage(
  conversationId: string,
  msg: { role: "user" | "assistant"; content: string; model?: string; flagged?: boolean; attachments?: string[] },
) {
  const db = await getDb();
  await db.insert(messages).values({ id: newId("msg"), conversationId, ...msg });
  await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
}

export async function listRecentConversations(botId: string, limit = 20) {
  const db = await getDb();
  return db
    .select()
    .from(conversations)
    .where(eq(conversations.botId, botId))
    .orderBy(desc(conversations.updatedAt))
    .limit(limit);
}

export async function getTranscript(conversationId: string) {
  const db = await getDb();
  return db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.createdAt));
}
