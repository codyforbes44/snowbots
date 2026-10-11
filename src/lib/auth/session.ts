import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { and, eq, gt, lt } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { UserRole } from "@/lib/db/schema";
import { randomToken, sha256 } from "./crypto";

const { users, sessions, bots } = schema;

export const SESSION_COOKIE = "sb_session";
const SESSION_TTL_MS = 30 * 24 * 3600_000;

type CookieJar = Pick<Awaited<ReturnType<typeof cookies>>, "get" | "set" | "delete">;
/**
 * Request cookie jar. Headless test scripts run outside a Next request, so they may install a
 * stand-in on globalThis.__sbTestCookies; in the app this is always next/headers' cookies().
 */
async function jar(): Promise<CookieJar> {
  return (globalThis as { __sbTestCookies?: CookieJar }).__sbTestCookies ?? (await cookies());
}
async function userAgent() {
  if ((globalThis as { __sbTestCookies?: unknown }).__sbTestCookies) return "test";
  return ((await headers()).get("user-agent") ?? "").slice(0, 300);
}
const REFRESH_WHEN_LEFT_MS = 15 * 24 * 3600_000;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified: boolean;
};

/** Creates a session row and sets the cookie. Call only from server actions / route handlers. */
export async function startSession(userId: string) {
  const token = randomToken();
  const db = await getDb();
  const ua = await userAgent();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({ id: sha256(token), userId, expiresAt, userAgent: ua });
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  // Opportunistic cleanup of this user's expired sessions.
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  (await jar()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function endSession() {
  const store = await jar();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    const db = await getDb();
    await db.delete(sessions).where(eq(sessions.id, sha256(token)));
  }
  store.delete(SESSION_COOKIE);
}

/** Revokes every session for a user (password change/reset, disable, role change). */
export async function revokeAllSessions(userId: string) {
  const db = await getDb();
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** The signed-in user for this request, or null. Disabled accounts never resolve. Memoised per request. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await jar()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();
  const id = sha256(token);
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())));
  if (!row || row.user.status !== "active") return null;
  // Sliding expiry: extend the row when it's more than halfway used (the cookie is refreshed on next login/action).
  if (row.session.expiresAt.getTime() - Date.now() < REFRESH_WHEN_LEFT_MS) {
    await db.update(sessions).set({ expiresAt: new Date(Date.now() + SESSION_TTL_MS) }).where(eq(sessions.id, id));
    try {
      (await jar()).set(SESSION_COOKIE, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        expires: new Date(Date.now() + SESSION_TTL_MS),
      });
    } catch {
      // Server Components can't set cookies; the DB row is extended either way.
    }
  }
  const u = row.user;
  return { id: u.id, email: u.email, name: u.name, role: u.role, emailVerified: Boolean(u.emailVerifiedAt) };
});

/** For pages/layouts: redirect to login when signed out. */
export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getCurrentUser();
  const { redirect } = await import("next/navigation"); // lazy: keeps this module loadable in headless tests
  if (!user) return redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser("/admin");
  const { redirect } = await import("next/navigation");
  if (user.role !== "admin") return redirect("/dashboard");
  return user;
}

export class AuthError extends Error {
  constructor(message = "Not allowed") {
    super(message);
    this.name = "AuthError";
  }
}

/** True if the user may manage this bot (owner, or any admin). */
export async function canAccessBot(user: SessionUser, botId: string): Promise<boolean> {
  if (user.role === "admin") return true;
  const db = await getDb();
  const [bot] = await db.select({ ownerId: bots.ownerId }).from(bots).where(eq(bots.id, botId));
  return Boolean(bot && bot.ownerId === user.id);
}

/**
 * Guard for every creator server action / route that touches a bot. Throws (never redirects)
 * so it is safe inside actions; pages use `requireBotPage`.
 */
export async function assertBotAccess(botId: string): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw new AuthError("Please sign in again.");
  if (!(await canAccessBot(user, botId))) throw new AuthError("You don't have access to this bot.");
  return user;
}

export async function assertAdmin(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") throw new AuthError("Admins only.");
  return user;
}

/** For bot pages: 404-style redirect when the bot isn't yours. */
export async function requireBotPage(botId: string): Promise<SessionUser> {
  const user = await requireUser(`/dashboard/bots/${botId}`);
  const { redirect } = await import("next/navigation");
  if (!(await canAccessBot(user, botId))) return redirect("/dashboard");
  return user;
}
