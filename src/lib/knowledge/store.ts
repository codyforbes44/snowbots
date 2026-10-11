import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";

const { botKnowledge } = schema;
const CHUNK_CHARS = 1200;
const MAX_CHUNKS_PER_SOURCE = 40;

/** Paragraph-aware chunking (~1.2k chars) so recall returns focused, self-contained snippets. */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const paras = text
    .split(/\n{1,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);
  const chunks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (p.length > size) {
      if (cur) chunks.push(cur);
      cur = "";
      for (let i = 0; i < p.length; i += size) chunks.push(p.slice(i, i + size));
      continue;
    }
    if ((cur + "\n" + p).length > size && cur) {
      chunks.push(cur);
      cur = p;
    } else {
      cur = cur ? `${cur}\n${p}` : p;
    }
  }
  if (cur) chunks.push(cur);
  return chunks.filter((c) => c.length >= 40);
}

/** Replaces any previous import of the same URL for this bot. */
export async function storeKnowledge(botId: string, sourceUrl: string, title: string, text: string): Promise<number> {
  const chunks = chunkText(text).slice(0, MAX_CHUNKS_PER_SOURCE);
  const db = await getDb();
  await db.delete(botKnowledge).where(and(eq(botKnowledge.botId, botId), eq(botKnowledge.sourceUrl, sourceUrl)));
  if (chunks.length) {
    await db.insert(botKnowledge).values(
      chunks.map((content, i) => ({ id: newId("kn"), botId, sourceUrl, title: title.slice(0, 200), chunk: i, content })),
    );
  }
  return chunks.length;
}

/** Full-text recall (same approach as memories; pgvector later). */
export async function recallKnowledge(botId: string, query: string, limit = 3): Promise<string[]> {
  const terms = query
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g)
    ?.slice(0, 12)
    .join(" | ");
  if (!terms) return [];
  const db = await getDb();
  const rows = await db
    .select({ content: botKnowledge.content })
    .from(botKnowledge)
    .where(and(eq(botKnowledge.botId, botId), sql`to_tsvector('english', ${botKnowledge.content}) @@ to_tsquery('english', ${terms})`))
    .orderBy(desc(sql`ts_rank(to_tsvector('english', ${botKnowledge.content}), to_tsquery('english', ${terms}))`))
    .limit(limit);
  return rows.map((r) => r.content);
}

export async function listKnowledgeSources(botId: string) {
  const db = await getDb();
  return db
    .select({
      sourceUrl: botKnowledge.sourceUrl,
      title: sql<string>`max(${botKnowledge.title})`,
      chunks: sql<number>`count(*)::int`,
      chars: sql<number>`sum(length(${botKnowledge.content}))::int`,
      importedAt: sql<string>`max(${botKnowledge.createdAt})`,
    })
    .from(botKnowledge)
    .where(eq(botKnowledge.botId, botId))
    .groupBy(botKnowledge.sourceUrl);
}

export async function deleteKnowledgeSource(botId: string, sourceUrl: string) {
  const db = await getDb();
  await db.delete(botKnowledge).where(and(eq(botKnowledge.botId, botId), eq(botKnowledge.sourceUrl, sourceUrl)));
}
