import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { generateObject } from "ai";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import { utilityModel } from "@/lib/ai/router";

const { memories } = schema;

/**
 * Hybrid recall: Postgres full-text relevance to the current message plus the
 * user's most important facts. Works on PGlite and Supabase with no extensions.
 * Phase 2 upgrades this to pgvector embeddings.
 */
export async function recallMemories(botId: string, endUserId: string, query: string): Promise<string[]> {
  const db = await getDb();
  const terms = query
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g)
    ?.slice(0, 12)
    .join(" | ");

  const relevant = terms
    ? await db
        .select({ content: memories.content })
        .from(memories)
        .where(
          and(
            eq(memories.botId, botId),
            eq(memories.endUserId, endUserId),
            sql`to_tsvector('english', ${memories.content}) @@ to_tsquery('english', ${terms})`,
          ),
        )
        .orderBy(
          desc(sql`ts_rank(to_tsvector('english', ${memories.content}), to_tsquery('english', ${terms}))`),
        )
        .limit(4)
    : [];

  const important = await db
    .select({ content: memories.content })
    .from(memories)
    .where(and(eq(memories.botId, botId), eq(memories.endUserId, endUserId)))
    .orderBy(desc(memories.importance), desc(memories.createdAt))
    .limit(4);

  return [...new Set([...relevant, ...important].map((m) => m.content))].slice(0, 8);
}

const extractionSchema = z.object({
  facts: z
    .array(
      z.object({
        content: z.string().describe("A durable fact about the user, third person, e.g. 'User's name is Sam'"),
        importance: z.number().int().min(1).max(5),
      }),
    )
    .max(3),
});

/** Extracts durable facts about the user from the latest exchange and stores new ones. */
export async function extractAndStoreMemories(opts: {
  botId: string;
  endUserId: string;
  userMessage: string;
  assistantMessage: string;
}) {
  const db = await getDb();
  const existing = await db
    .select({ content: memories.content })
    .from(memories)
    .where(and(eq(memories.botId, opts.botId), eq(memories.endUserId, opts.endUserId)))
    .orderBy(desc(memories.createdAt))
    .limit(30);
  const known = new Set(existing.map((e) => e.content.toLowerCase()));

  let facts: { content: string; importance: number }[] = [];
  const model = utilityModel();

  if (model) {
    try {
      const { object } = await generateObject({
        maxTokens: 800,
        model,
        schema: extractionSchema,
        prompt: `Extract up to 3 NEW durable facts about the user (name, preferences, life details, goals) from this exchange. Ignore small talk. Skip anything already known.

Known facts:
${existing.map((e) => `- ${e.content}`).join("\n") || "(none)"}

User: ${opts.userMessage}
Assistant: ${opts.assistantMessage}`,
      });
      facts = object.facts;
    } catch (err) {
      console.warn("[memory] extraction failed", err);
    }
  } else {
    facts = heuristicFacts(opts.userMessage);
  }

  const fresh = facts.filter((f) => f.content && !known.has(f.content.toLowerCase()));
  if (fresh.length) {
    await db.insert(memories).values(
      fresh.map((f) => ({
        id: newId("mem"),
        botId: opts.botId,
        endUserId: opts.endUserId,
        content: f.content,
        importance: f.importance,
      })),
    );
  }
}

/** Keyless fallback so memory works in dev mock mode. */
function heuristicFacts(text: string) {
  const out: { content: string; importance: number }[] = [];
  const rules: [RegExp, (m: RegExpMatchArray) => string, number][] = [
    [/\bmy name is ([A-Z][a-z]+)/i, (m) => `User's name is ${m[1]}`, 5],
    [/\bi live in ([A-Za-z ,]{2,40})/i, (m) => `User lives in ${m[1].trim()}`, 4],
    [/\bi (?:love|like|enjoy) ([A-Za-z ]{2,40})/i, (m) => `User likes ${m[1].trim()}`, 3],
    [/\bi(?:'m| am) a[n]? ([A-Za-z ]{2,40})/i, (m) => `User is a ${m[1].trim()}`, 3],
  ];
  for (const [re, fmt, importance] of rules) {
    const m = text.match(re);
    if (m) out.push({ content: fmt(m), importance });
  }
  return out.slice(0, 3);
}

export async function listMemories(botId: string, endUserId: string) {
  const db = await getDb();
  return db
    .select()
    .from(memories)
    .where(and(eq(memories.botId, botId), eq(memories.endUserId, endUserId)))
    .orderBy(desc(memories.importance), desc(memories.createdAt));
}
