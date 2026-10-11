import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

const { relationshipState } = schema;

export type RelationshipSnapshot = {
  xp: number;
  level: number;
  affection: number;
  streakDays: number;
  nextLevelXp: number;
};

const XP_PER_MESSAGE = 10;
const STREAK_BONUS_XP = 25;

/** Level curve: each level needs progressively more XP (50, 200, 450, 800...). */
export const xpForLevel = (level: number) => 50 * (level - 1) ** 2;
export const levelForXp = (xp: number) => Math.floor(Math.sqrt(xp / 50)) + 1;

function snapshot(row: { xp: number; level: number; affection: number; streakDays: number }): RelationshipSnapshot {
  return { ...row, nextLevelXp: xpForLevel(row.level + 1) };
}

export async function getRelationship(botId: string, endUserId: string): Promise<RelationshipSnapshot | null> {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(relationshipState)
    .where(and(eq(relationshipState.botId, botId), eq(relationshipState.endUserId, endUserId)));
  return row ? snapshot(row) : null;
}

/** Awards XP for a message, maintains daily streaks, and returns whether the user leveled up. */
export async function awardMessageXp(botId: string, endUserId: string) {
  const db = await getDb();
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

  const [row] = await db
    .select()
    .from(relationshipState)
    .where(and(eq(relationshipState.botId, botId), eq(relationshipState.endUserId, endUserId)));

  if (!row) {
    const next = { xp: XP_PER_MESSAGE, level: 1, affection: 1, streakDays: 1 };
    await db.insert(relationshipState).values({ botId, endUserId, ...next, lastActiveDate: today });
    return { state: snapshot(next), leveledUp: false };
  }

  let streakDays = row.streakDays;
  let bonus = 0;
  if (row.lastActiveDate !== today) {
    streakDays = row.lastActiveDate === yesterday ? streakDays + 1 : 1;
    bonus = streakDays > 1 ? STREAK_BONUS_XP : 0;
  }
  const xp = row.xp + XP_PER_MESSAGE + bonus;
  const level = levelForXp(xp);
  const affection = Math.min(100, row.affection + 1);

  await db
    .update(relationshipState)
    .set({ xp, level, affection, streakDays, lastActiveDate: today })
    .where(and(eq(relationshipState.botId, botId), eq(relationshipState.endUserId, endUserId)));

  return { state: snapshot({ xp, level, affection, streakDays }), leveledUp: level > row.level };
}
