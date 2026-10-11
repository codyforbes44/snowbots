import "server-only";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { AuthTokenType, UserRole, UserStatus } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { actionEmail, sendEmail } from "@/lib/email";
import { hashPassword, passwordProblem, randomToken, sha256, verifyPassword } from "./crypto";
import { revokeAllSessions, startSession } from "./session";

const { users, authTokens, auditLog } = schema;

const TOKEN_TTL: Record<AuthTokenType, number> = {
  verify_email: 48 * 3600_000,
  reset_password: 60 * 60_000,
  admin_setup: 24 * 3600_000,
};

export const normalizeEmail = (e: string) => e.trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (e: string) => EMAIL_RE.test(e) && e.length <= 254;

/** Emails that become admins once they prove inbox ownership (ADMIN_EMAILS="a@x.com,b@y.com"). */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "").split(",").map(normalizeEmail).filter(Boolean);
}

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

export async function audit(actorId: string | null, action: string, target: { type?: string; id?: string } = {}, meta: Record<string, unknown> = {}) {
  const db = await getDb();
  await db.insert(auditLog).values({ id: newId("aud"), actorId, action, targetType: target.type ?? "", targetId: target.id ?? "", meta });
}

// ---------------------------------------------------------------------------
// One-time tokens
// ---------------------------------------------------------------------------
async function issueToken(userId: string, type: AuthTokenType): Promise<string> {
  const db = await getDb();
  // One live token per (user, type): older links stop working when a new one is sent.
  await db.update(authTokens).set({ usedAt: new Date() }).where(and(eq(authTokens.userId, userId), eq(authTokens.type, type), isNull(authTokens.usedAt)));
  const raw = randomToken();
  await db.insert(authTokens).values({ id: sha256(raw), userId, type, expiresAt: new Date(Date.now() + TOKEN_TTL[type]) });
  return raw;
}

/** Peek without consuming (to render the form). */
export async function peekToken(raw: string, type: AuthTokenType) {
  if (!raw) return null;
  const db = await getDb();
  const [t] = await db
    .select({ token: authTokens, user: users })
    .from(authTokens)
    .innerJoin(users, eq(users.id, authTokens.userId))
    .where(and(eq(authTokens.id, sha256(raw)), eq(authTokens.type, type), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())));
  return t ?? null;
}

async function consumeToken(raw: string, type: AuthTokenType) {
  const t = await peekToken(raw, type);
  if (!t) return null;
  const db = await getDb();
  const used = await db
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(authTokens.id, t.token.id), isNull(authTokens.usedAt)))
    .returning({ id: authTokens.id });
  return used.length ? t.user : null; // lost a race → treat as used
}

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------
async function sendVerification(user: { id: string; email: string }) {
  const raw = await issueToken(user.id, "verify_email");
  const url = `${appUrl()}/verify-email?token=${raw}`;
  const { html, text } = actionEmail({ heading: "Confirm your email", body: "Confirm this address to finish setting up your SnowBots account.", cta: "Confirm email", url });
  return sendEmail({ to: user.email, subject: "Confirm your SnowBots email", html, text });
}

async function sendReset(user: { id: string; email: string }) {
  const raw = await issueToken(user.id, "reset_password");
  const url = `${appUrl()}/reset-password?token=${raw}`;
  const { html, text } = actionEmail({ heading: "Reset your password", body: "Use this link within 60 minutes to choose a new password.", cta: "Choose a new password", url });
  return sendEmail({ to: user.email, subject: "Reset your SnowBots password", html, text });
}

// ---------------------------------------------------------------------------
// Public flows
// ---------------------------------------------------------------------------
export type Result = { ok: true; message?: string } | { ok: false; error: string };

export async function signUp(input: { email: string; password: string; name: string }): Promise<Result> {
  const email = normalizeEmail(input.email);
  if (!isEmail(email)) return { ok: false, error: "Enter a valid email address." };
  const pwErr = passwordProblem(input.password);
  if (pwErr) return { ok: false, error: pwErr };
  const db = await getDb();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  // Never let sign-up take over an existing row (including password-less invites): only the emailed
  // invite/reset link, which proves inbox ownership, can set a password on an existing account.
  if (existing) return { ok: false, error: "An account with this email already exists. Log in, or use “Forgot password” to get a link." };

  const passwordHash = await hashPassword(input.password);
  const userId = newId("usr");
  await db.insert(users).values({ id: userId, email, name: input.name.trim().slice(0, 80), passwordHash, role: "creator" });
  await audit(userId, "user.signup", { type: "user", id: userId });
  await sendVerification({ id: userId, email });
  await startSession(userId);
  return { ok: true };
}

export async function logIn(input: { email: string; password: string }): Promise<Result> {
  const email = normalizeEmail(input.email);
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.email, email));
  const ok = await verifyPassword(input.password, user?.passwordHash);
  if (!user || !ok) {
    if (user) await audit(user.id, "user.login_failed", { type: "user", id: user.id });
    return { ok: false, error: "Wrong email or password." };
  }
  if (user.status !== "active") return { ok: false, error: "This account is disabled. Contact support." };
  await startSession(user.id);
  await audit(user.id, "user.login", { type: "user", id: user.id });
  return { ok: true };
}

export async function verifyEmailToken(raw: string): Promise<Result> {
  const user = await consumeToken(raw, "verify_email");
  if (!user) return { ok: false, error: "This link is invalid or has expired." };
  const db = await getDb();
  const promote = adminEmails().includes(user.email) && user.role !== "admin";
  await db.update(users).set({ emailVerifiedAt: user.emailVerifiedAt ?? new Date(), ...(promote ? { role: "admin" as UserRole } : {}) }).where(eq(users.id, user.id));
  await audit(user.id, "user.email_verified", { type: "user", id: user.id }, promote ? { promotedToAdmin: true } : {});
  return { ok: true, message: promote ? "Email confirmed. Admin access is enabled for this account." : "Email confirmed." };
}

export async function resendVerification(userId: string): Promise<Result> {
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return { ok: false, error: "Account not found." };
  if (user.emailVerifiedAt) return { ok: true, message: "Your email is already confirmed." };
  const sent = await sendVerification(user);
  return sent.ok ? { ok: true, message: `Confirmation email sent to ${user.email}.` } : { ok: false, error: sent.error };
}

/** Always answers the same way (no account enumeration). */
export async function requestPasswordReset(emailRaw: string): Promise<Result> {
  const email = normalizeEmail(emailRaw);
  const generic: Result = { ok: true, message: "If an account exists for that email, a reset link is on its way." };
  if (!isEmail(email)) return generic;
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (user && user.status === "active") {
    await sendReset(user);
    await audit(user.id, "user.reset_requested", { type: "user", id: user.id });
  }
  return generic;
}

export async function resetPassword(raw: string, password: string): Promise<Result> {
  const pwErr = passwordProblem(password);
  if (pwErr) return { ok: false, error: pwErr };
  const user = await consumeToken(raw, "reset_password");
  if (!user) return { ok: false, error: "This link is invalid or has expired. Request a new one." };
  const db = await getDb();
  // Receiving the email proves inbox ownership, so a reset also confirms the address (and grants admin to ADMIN_EMAILS).
  const promote = adminEmails().includes(user.email) && user.role !== "admin";
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password), emailVerifiedAt: user.emailVerifiedAt ?? new Date(), ...(promote ? { role: "admin" as UserRole } : {}) })
    .where(eq(users.id, user.id));
  await revokeAllSessions(user.id);
  await audit(user.id, "user.password_reset", { type: "user", id: user.id }, promote ? { promotedToAdmin: true } : {});
  if (user.status === "active") await startSession(user.id);
  return { ok: true };
}

export async function changePassword(userId: string, current: string, next: string): Promise<Result> {
  const pwErr = passwordProblem(next);
  if (pwErr) return { ok: false, error: pwErr };
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user || !(await verifyPassword(current, user.passwordHash))) return { ok: false, error: "Current password is wrong." };
  await db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, userId));
  await revokeAllSessions(userId);
  await startSession(userId);
  await audit(userId, "user.password_changed", { type: "user", id: userId });
  return { ok: true, message: "Password updated. Other devices were signed out." };
}

// ---------------------------------------------------------------------------
// First admin bootstrap (/setup): only while no admin exists, only for ADMIN_EMAILS,
// and only via a link mailed to that inbox, so nobody can claim admin by guessing the email.
// ---------------------------------------------------------------------------
export async function adminExists(): Promise<boolean> {
  const db = await getDb();
  const [{ n }] = await db.select({ n: count() }).from(users).where(eq(users.role, "admin"));
  return n > 0;
}

export async function requestAdminSetup(emailRaw: string): Promise<Result> {
  const email = normalizeEmail(emailRaw);
  const generic: Result = { ok: true, message: "If that address is allowed to administer SnowBots, a setup link is on its way." };
  if (await adminExists()) return { ok: false, error: "Setup is already complete. Log in instead." };
  if (!adminEmails().includes(email)) return generic;
  const db = await getDb();
  let [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user) {
    const id = newId("usr");
    await db.insert(users).values({ id, email, name: "Admin", role: "creator" });
    [user] = await db.select().from(users).where(eq(users.id, id));
  }
  const raw = await issueToken(user.id, "admin_setup");
  const url = `${appUrl()}/setup/complete?token=${raw}`;
  const { html, text } = actionEmail({ heading: "Set up your SnowBots admin account", body: "Choose a password to finish creating the administrator account. This link works once and expires in 24 hours.", cta: "Set admin password", url });
  const sent = await sendEmail({ to: email, subject: "SnowBots admin setup", html, text });
  await audit(user.id, "admin.setup_requested", { type: "user", id: user.id });
  return sent.ok ? generic : { ok: false, error: sent.error };
}

export async function completeAdminSetup(raw: string, password: string): Promise<Result> {
  const pwErr = passwordProblem(password);
  if (pwErr) return { ok: false, error: pwErr };
  const user = await consumeToken(raw, "admin_setup");
  if (!user || !adminEmails().includes(user.email)) return { ok: false, error: "This link is invalid or has expired." };
  const db = await getDb();
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password), role: "admin", status: "active", emailVerifiedAt: user.emailVerifiedAt ?? new Date() })
    .where(eq(users.id, user.id));
  await revokeAllSessions(user.id);
  await audit(user.id, "admin.setup_completed", { type: "user", id: user.id });
  await startSession(user.id);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Admin user management (callers must assertAdmin first)
// ---------------------------------------------------------------------------
export async function adminSetRole(actorId: string, userId: string, role: UserRole): Promise<Result> {
  if (actorId === userId && role !== "admin") return { ok: false, error: "You can't remove your own admin role." };
  const db = await getDb();
  await db.update(users).set({ role }).where(eq(users.id, userId));
  await revokeAllSessions(userId);
  await audit(actorId, "admin.user_role", { type: "user", id: userId }, { role });
  return { ok: true, message: `Role set to ${role}.` };
}

export async function adminSetStatus(actorId: string, userId: string, status: UserStatus): Promise<Result> {
  if (actorId === userId) return { ok: false, error: "You can't disable your own account." };
  const db = await getDb();
  await db.update(users).set({ status }).where(eq(users.id, userId));
  if (status === "disabled") await revokeAllSessions(userId);
  await audit(actorId, "admin.user_status", { type: "user", id: userId }, { status });
  return { ok: true, message: status === "disabled" ? "Account disabled and signed out everywhere." : "Account re-enabled." };
}

export async function adminVerifyEmail(actorId: string, userId: string): Promise<Result> {
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return { ok: false, error: "User not found." };
  await db.update(users).set({ emailVerifiedAt: user.emailVerifiedAt ?? new Date() }).where(eq(users.id, userId));
  await audit(actorId, "admin.user_verified", { type: "user", id: userId });
  return { ok: true, message: "Email marked as confirmed." };
}

export async function adminSendReset(actorId: string, userId: string): Promise<Result> {
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return { ok: false, error: "User not found." };
  const sent = await sendReset(user);
  await audit(actorId, "admin.user_reset_sent", { type: "user", id: userId });
  return sent.ok ? { ok: true, message: `Reset link sent to ${user.email}.` } : { ok: false, error: sent.error };
}

export async function adminRevokeSessions(actorId: string, userId: string): Promise<Result> {
  await revokeAllSessions(userId);
  await audit(actorId, "admin.user_signed_out", { type: "user", id: userId });
  return { ok: true, message: "Signed out of all devices." };
}

export async function adminDeleteUser(actorId: string, userId: string): Promise<Result> {
  if (actorId === userId) return { ok: false, error: "You can't delete your own account." };
  const db = await getDb();
  const [{ n }] = await db.select({ n: count() }).from(schema.bots).where(eq(schema.bots.ownerId, userId));
  if (n > 0) return { ok: false, error: `This user owns ${n} bot(s). Reassign them first (Admin → Bots).` };
  await revokeAllSessions(userId);
  await db.delete(authTokens).where(eq(authTokens.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await audit(actorId, "admin.user_deleted", { type: "user", id: userId });
  return { ok: true, message: "User deleted." };
}

export async function adminCreateUser(actorId: string, input: { email: string; name: string; role: UserRole }): Promise<Result> {
  const email = normalizeEmail(input.email);
  if (!isEmail(email)) return { ok: false, error: "Enter a valid email address." };
  const db = await getDb();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) return { ok: false, error: "A user with this email already exists." };
  const id = newId("usr");
  await db.insert(users).values({ id, email, name: input.name.trim().slice(0, 80), role: input.role });
  // Invite = a password-reset link (proves the inbox and sets the password in one step).
  const sent = await sendReset({ id, email });
  await audit(actorId, "admin.user_created", { type: "user", id }, { role: input.role });
  return sent.ok ? { ok: true, message: `Invited ${email}. They'll get a link to set a password.` } : { ok: false, error: `User created, but the invite email failed: ${sent.error}` };
}
