import { cookies } from "next/headers";
import { getRelationship } from "@/lib/services/gamification";
import { listMemories } from "@/lib/services/memory";
import { ensureWelcomeGrant, getBalance } from "@/lib/services/credits";
import { USER_COOKIE } from "@/lib/constants";

export const runtime = "nodejs";

/** Relationship progress, remembered facts and credit balance for the current end user. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const uid = (await cookies()).get(USER_COOKIE)?.value;
  if (!uid) return Response.json({ relationship: null, memories: [], balance: null });

  await ensureWelcomeGrant(uid);
  const [relationship, memories, balance] = await Promise.all([
    getRelationship(id, uid),
    listMemories(id, uid),
    getBalance(uid),
  ]);
  return Response.json({ relationship, memories: memories.map((m) => m.content), balance });
}
