"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { changePassword, resendVerification } from "@/lib/auth/accounts";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import type { ActionState } from "@/app/dashboard/actions";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function resendVerificationAction(_: ActionState): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Please sign in again." };
  if (!(await rateLimit(`verify:resend:${user.id}`, { limit: 3, windowMs: 15 * 60_000 }))) return { error: "Too many emails. Try again in a few minutes." };
  const r = await resendVerification(user.id);
  return r.ok ? { ok: r.message } : { error: r.error };
}

export async function changePasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Please sign in again." };
  if (!(await rateLimit(`pw:change:${user.id}`, { limit: 6, windowMs: 15 * 60_000 }))) return { error: "Too many attempts. Wait a few minutes." };
  if (str(fd, "next") !== str(fd, "confirm")) return { error: "New passwords don't match." };
  const r = await changePassword(user.id, str(fd, "current"), str(fd, "next"));
  return r.ok ? { ok: r.message } : { error: r.error };
}

export async function updateProfileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Please sign in again." };
  const name = str(fd, "name").trim().slice(0, 80);
  const db = await getDb();
  await db.update(schema.users).set({ name }).where(eq(schema.users.id, user.id));
  revalidatePath("/dashboard", "layout");
  return { ok: "Profile saved." };
}
