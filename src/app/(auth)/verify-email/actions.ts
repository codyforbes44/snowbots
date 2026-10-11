"use server";

import { verifyEmailToken } from "@/lib/auth/accounts";
import type { ActionState } from "@/app/dashboard/actions";

export async function verifyEmailAction(token: string, _: ActionState): Promise<ActionState> {
  const r = await verifyEmailToken(token);
  return r.ok ? { ok: r.message } : { error: r.error };
}
