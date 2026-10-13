import { anonMessagesLeft, getFanContext } from "@/lib/fan/accounts";
import { getRelationship } from "@/lib/services/gamification";
import { listMemories } from "@/lib/services/memory";
import { ensureWelcomeGrant, getBalance } from "@/lib/services/credits";

export const runtime = "nodejs";

/** Relationship progress, remembered facts and credit balance for the current end user. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const fan = await getFanContext();
  const uid = fan.endUserId;
  const anonLeft = fan.loggedIn ? null : await anonMessagesLeft(fan.deviceId);
  if (!uid) return Response.json({ relationship: null, memories: [], balance: null, loggedIn: false, anonLeft });

  await ensureWelcomeGrant(uid);
  const [relationship, memories, balance] = await Promise.all([
    getRelationship(id, uid),
    listMemories(id, uid),
    getBalance(uid),
  ]);
  return Response.json({ relationship, memories: memories.map((m) => m.content), balance, loggedIn: fan.loggedIn, anonLeft });
}
