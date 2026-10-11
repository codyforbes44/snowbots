"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { rateLimit } from "@/lib/rate-limit";
import {
  completeAdminSetup,
  logIn,
  requestAdminSetup,
  requestPasswordReset,
  resetPassword,
  signUp,
} from "@/lib/auth/accounts";
import { endSession } from "@/lib/auth/session";
import { safeNext } from "@/lib/auth/redirect";
import type { ActionState } from "@/app/dashboard/actions";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function clientIp() {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "local";
}

const TOO_MANY: ActionState = { error: "Too many attempts. Wait a few minutes and try again." };

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const email = str(fd, "email").trim().toLowerCase();
  const ip = await clientIp();
  if (!(await rateLimit(`login:ip:${ip}`, { limit: 20, windowMs: 15 * 60_000 })) || !(await rateLimit(`login:email:${email}`, { limit: 8, windowMs: 15 * 60_000 }))) return TOO_MANY;
  const r = await logIn({ email, password: str(fd, "password") });
  if (!r.ok) return { error: r.error };
  redirect(safeNext(str(fd, "next")));
}

export async function signupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await rateLimit(`signup:${await clientIp()}`, { limit: 5, windowMs: 60 * 60_000 }))) return TOO_MANY;
  if (str(fd, "terms") !== "on") return { error: "Please accept the terms to continue." };
  const r = await signUp({ email: str(fd, "email"), password: str(fd, "password"), name: str(fd, "name") });
  if (!r.ok) return { error: r.error };
  redirect("/dashboard?welcome=1");
}

export async function forgotAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const email = str(fd, "email").trim().toLowerCase();
  if (!(await rateLimit(`forgot:${await clientIp()}`, { limit: 10, windowMs: 60 * 60_000 })) || !(await rateLimit(`forgot:${email}`, { limit: 3, windowMs: 60 * 60_000 }))) return TOO_MANY;
  const r = await requestPasswordReset(email);
  return r.ok ? { ok: r.message } : { error: r.error };
}

export async function resetAction(token: string, _: ActionState, fd: FormData): Promise<ActionState> {
  if (str(fd, "password") !== str(fd, "confirm")) return { error: "Passwords don't match." };
  const r = await resetPassword(token, str(fd, "password"));
  if (!r.ok) return { error: r.error };
  redirect("/dashboard");
}

export async function setupRequestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await rateLimit(`setup:${await clientIp()}`, { limit: 5, windowMs: 60 * 60_000 }))) return TOO_MANY;
  const r = await requestAdminSetup(str(fd, "email"));
  return r.ok ? { ok: r.message } : { error: r.error };
}

export async function setupCompleteAction(token: string, _: ActionState, fd: FormData): Promise<ActionState> {
  if (str(fd, "password") !== str(fd, "confirm")) return { error: "Passwords don't match." };
  const r = await completeAdminSetup(token, str(fd, "password"));
  if (!r.ok) return { error: r.error };
  redirect("/admin");
}

export async function logoutAction() {
  await endSession();
  redirect("/login");
}
