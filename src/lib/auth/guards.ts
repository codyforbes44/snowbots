import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { AuthError, assertBotAccess, type SessionUser } from "./session";

/**
 * Child-object scoping for dashboard actions. `assertBotAccess(botId)` proves the user may manage
 * the bot; these prove a client-supplied child id (sheet/asset/post) actually belongs to that bot,
 * closing IDOR holes where an attacker passes their own botId with someone else's assetId.
 */
type Kind = "sheet" | "asset" | "post";

async function childBotId(kind: Kind, id: string): Promise<string | undefined> {
  const db = await getDb();
  const t = kind === "sheet" ? schema.characterSheets : kind === "asset" ? schema.mediaAssets : schema.socialPosts;
  const [row] = await db.select({ botId: t.botId }).from(t).where(eq(t.id, id));
  return row?.botId;
}

export async function assertChildOfBot(kind: Kind, id: string, botId: string) {
  if (!id || (await childBotId(kind, id)) !== botId) throw new AuthError("Not found.");
}

/** Bot access + every listed child belongs to the bot. Throws AuthError. */
export async function assertBotScope(botId: string, children: Partial<Record<Kind, string>> = {}): Promise<SessionUser> {
  const user = await assertBotAccess(botId);
  for (const [kind, id] of Object.entries(children) as [Kind, string][]) await assertChildOfBot(kind, id, botId);
  return user;
}

/** For ActionState-returning actions: turns AuthError into `{ error }` instead of a 500. */
export async function guardState(
  botId: string,
  children?: Partial<Record<Kind, string>>,
): Promise<{ user: SessionUser; error?: undefined } | { user?: undefined; error: string }> {
  try {
    return { user: await assertBotScope(botId, children) };
  } catch (err) {
    if (err instanceof AuthError) return { error: err.message };
    throw err;
  }
}
