import "server-only";
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import { USER_COOKIE } from "@/lib/constants";
import { actionEmail, sendEmail } from "@/lib/email";
import { randomToken, sha256 } from "@/lib/auth/crypto";
import { safeNext } from "@/lib/auth/redirect";
import { hmac } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";
import { linkBaseForHost } from "./hosts";

/**
 * Fan accounts: passwordless email (magic-link) login for fans, separate from creator auth.
 *
 * Model: a `fan_accounts` row owns a dedicated *primary* end_user id that is never written to a
 * device cookie. Every device (anonymous `sb_uid` cookie end_user) that signs in is merged into the
 * primary id and linked via end_users.account_id. While signed in, every fan code path resolves
 * the fan to the primary id (getFanId); signed out, it's the device's anonymous id again.
 */
const { fanAccounts, fanLoginTokens, fanSessions, fanWelcomeClaims, endUsers } = schema;

export const FAN_SESSION_COOKIE = "sb_fan";
export const FAN_LOGIN_TTL_MS = 15 * 60_000;
const FAN_SESSION_TTL_MS = 30 * 24 * 3600_000;
export const FAN_ANON_MESSAGE_LIMIT = () => Number(process.env.FAN_ANON_MESSAGE_LIMIT ?? 20);
export const LOGIN_REQUIRED_ERROR = "login_required";

export const normalizeEmail = (e: string) => e.trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (e: string) => EMAIL_RE.test(e) && e.length <= 254;
export const emailHash = (email: string) => hmac(`fan-email:${normalizeEmail(email)}`);

type CookieJar = Pick<Awaited<ReturnType<typeof cookies>>, "get" | "set" | "delete">;
/** Same test seam as lib/auth/session.ts: headless scripts install globalThis.__sbTestCookies. */
async function jar(): Promise<CookieJar> {
  return (globalThis as { __sbTestCookies?: CookieJar }).__sbTestCookies ?? (await cookies());
}
async function userAgent() {
  if ((globalThis as { __sbTestCookies?: unknown }).__sbTestCookies) return "test";
  try {
    return ((await headers()).get("user-agent") ?? "").slice(0, 300);
  } catch {
    return "";
  }
}
const cookieOpts = (expires: Date) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  expires,
});

// ---------------------------------------------------------------------------
// Identity resolution
// ---------------------------------------------------------------------------
export type FanContext =
  | { loggedIn: true; endUserId: string; deviceId: string | null; accountId: string; email: string }
  | { loggedIn: false; endUserId: string | null; deviceId: string | null };

export async function getFanContext(): Promise<FanContext> {
  const store = await jar();
  const deviceId = store.get(USER_COOKIE)?.value ?? null;
  const token = store.get(FAN_SESSION_COOKIE)?.value;
  if (token) {
    const db = await getDb();
    const [row] = await db
      .select({ account: fanAccounts })
      .from(fanSessions)
      .innerJoin(fanAccounts, eq(fanAccounts.id, fanSessions.accountId))
      .where(and(eq(fanSessions.id, sha256(token)), gt(fanSessions.expiresAt, new Date()), isNull(fanAccounts.deletedAt)));
    if (row) {
      return { loggedIn: true, endUserId: row.account.primaryEndUserId, deviceId, accountId: row.account.id, email: row.account.email };
    }
  }
  return { loggedIn: false, endUserId: deviceId, deviceId };
}

/** The end_user id every fan route should act as (account primary id when signed in). */
export async function getFanId(): Promise<string | null> {
  return (await getFanContext()).endUserId;
}

/** For checkout and other account-only features. */
export async function isFanLoggedIn(): Promise<boolean> {
  return (await getFanContext()).loggedIn;
}

/** True when this end_user id is a verified account's primary id (welcome credits, etc.). */
export async function verifiedAccountFor(endUserId: string) {
  const db = await getDb();
  const [a] = await db
    .select()
    .from(fanAccounts)
    .where(and(eq(fanAccounts.primaryEndUserId, endUserId), isNull(fanAccounts.deletedAt)));
  return a?.emailVerifiedAt ? a : null;
}

// ---------------------------------------------------------------------------
// Magic link request
// ---------------------------------------------------------------------------
export type FanResult = { ok: true; message?: string } | { ok: false; error: string; status?: number };
export const GENERIC_SENT = "If that address can receive email, a sign-in link is on its way. It expires in 15 minutes.";

/**
 * Sends a sign-in link. Always returns the same message for any well-formed email (no account
 * enumeration): unknown emails get a link too, and the account is only created on verify.
 */
export async function requestFanLogin(input: { email: string; host: string | null; ip: string | null; returnPath?: string }): Promise<FanResult> {
  const email = normalizeEmail(input.email ?? "");
  if (!isEmail(email)) return { ok: false, error: "Enter a valid email address.", status: 400 };
  const ipOk = !input.ip || (await rateLimit(`fanlogin:ip:${input.ip}`, { limit: 10, windowMs: 3600_000 }));
  const emOk = await rateLimit(`fanlogin:em:${emailHash(email)}`, { limit: 5, windowMs: 3600_000 });
  if (!ipOk) return { ok: false, error: "Too many sign-in requests. Try again later.", status: 429 };
  if (!emOk) return { ok: true, message: GENERIC_SENT }; // silently drop: don't reveal per-address state

  const db = await getDb();
  const base = await linkBaseForHost(input.host);
  const returnPath = safeNext(input.returnPath, "/account");
  // One live link per email: older links stop working when a new one is sent.
  await db.update(fanLoginTokens).set({ usedAt: new Date() }).where(and(eq(fanLoginTokens.email, email), isNull(fanLoginTokens.usedAt)));
  await db.delete(fanLoginTokens).where(lt(fanLoginTokens.expiresAt, new Date(Date.now() - 24 * 3600_000)));
  const raw = randomToken();
  await db.insert(fanLoginTokens).values({
    id: sha256(raw),
    email,
    host: new URL(base).host,
    returnPath,
    expiresAt: new Date(Date.now() + FAN_LOGIN_TTL_MS),
  });
  // The link opens a confirm page (POST to sign in), so email link scanners can't burn the token.
  const url = `${base}/account/confirm?token=${encodeURIComponent(raw)}`;
  const { html, text } = actionEmail({
    heading: "Your sign-in link",
    body: "Tap the button to sign in and keep your chats and credits. This link works once and expires in 15 minutes.",
    cta: "Sign in",
    url,
  });
  const sent = await sendEmail({ to: email, subject: "Your sign-in link", html, text });
  if (!sent.ok) console.error("[fan] login email failed");
  return { ok: true, message: GENERIC_SENT };
}

// ---------------------------------------------------------------------------
// Verify + merge
// ---------------------------------------------------------------------------
export type VerifyResult = { ok: true; accountId: string; returnPath: string; created: boolean } | { ok: false; error: string };

/**
 * Consumes a link token (single use, 15 min, must be used on the host it was issued for), creates
 * or loads the account, merges this device's anonymous data into it and starts a fan session.
 */
export async function verifyFanLogin(raw: string, opts: { host: string | null }): Promise<VerifyResult> {
  if (!raw) return { ok: false, error: "This sign-in link is invalid or has expired." };
  const db = await getDb();
  const used = await db
    .update(fanLoginTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(fanLoginTokens.id, sha256(raw)), isNull(fanLoginTokens.usedAt), gt(fanLoginTokens.expiresAt, new Date())))
    .returning();
  const t = used[0];
  if (!t) return { ok: false, error: "This sign-in link is invalid, was already used, or has expired. Request a new one." };
  const host = (opts.host ?? "").toLowerCase();
  if (host && t.host !== host) return { ok: false, error: "Open this sign-in link on the site where you requested it." };

  let created = false;
  let [account] = await db.select().from(fanAccounts).where(and(eq(fanAccounts.email, t.email), isNull(fanAccounts.deletedAt)));
  if (!account) {
    const id = newId("fan");
    const primary = newId("usr");
    const inserted = await db
      .insert(fanAccounts)
      .values({ id, email: t.email, primaryEndUserId: primary, emailVerifiedAt: new Date() })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      created = true;
      account = inserted[0];
      await db.insert(endUsers).values({ id: primary, accountId: id }).onConflictDoNothing();
    } else {
      [account] = await db.select().from(fanAccounts).where(eq(fanAccounts.email, t.email)); // lost a race
    }
  }
  if (!account) return { ok: false, error: "Couldn't sign you in. Please try again." };
  await db.update(fanAccounts).set({ lastLoginAt: new Date(), emailVerifiedAt: account.emailVerifiedAt ?? new Date() }).where(eq(fanAccounts.id, account.id));

  const store = await jar();
  const deviceId = store.get(USER_COOKIE)?.value;
  if (deviceId && /^usr_[a-z0-9]+$/.test(deviceId)) await mergeEndUserIntoAccount(deviceId, account.id);
  await startFanSession(account.id);
  return { ok: true, accountId: account.id, returnPath: t.returnPath, created };
}

async function startFanSession(accountId: string) {
  const db = await getDb();
  const token = randomToken();
  const expiresAt = new Date(Date.now() + FAN_SESSION_TTL_MS);
  await db.insert(fanSessions).values({ id: sha256(token), accountId, expiresAt, userAgent: await userAgent() });
  await db.delete(fanSessions).where(and(eq(fanSessions.accountId, accountId), lt(fanSessions.expiresAt, new Date())));
  (await jar()).set(FAN_SESSION_COOKIE, token, cookieOpts(expiresAt));
}

/** Ends this device's fan session and gives the device a fresh anonymous id. */
export async function logoutFan() {
  const store = await jar();
  const token = store.get(FAN_SESSION_COOKIE)?.value;
  if (token) {
    const db = await getDb();
    await db.delete(fanSessions).where(eq(fanSessions.id, sha256(token)));
  }
  store.delete(FAN_SESSION_COOKIE);
}

/**
 * Moves everything owned by `deviceId` onto the account's primary end_user. Idempotent (a second
 * run finds nothing left to move) and serialized per account with an advisory lock, so two devices
 * signing in at once can't interleave. Data already on the account is never overwritten:
 * same-bot conversations are combined, relationship stats keep the higher value, and the 18+
 * attestation keeps the most recent acceptance.
 */
export async function mergeEndUserIntoAccount(deviceId: string, accountId: string) {
  const db = await getDb();
  const [account] = await db.select().from(fanAccounts).where(eq(fanAccounts.id, accountId));
  if (!account) throw new Error("fan account not found");
  const primary = account.primaryEndUserId;
  if (deviceId === primary) return;
  // Never merge another account's primary identity.
  const [owner] = await db.select({ id: fanAccounts.id }).from(fanAccounts).where(eq(fanAccounts.primaryEndUserId, deviceId));
  if (owner) return;

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"fanmerge:" + primary}))`);
    await tx.insert(endUsers).values({ id: primary, accountId }).onConflictDoNothing();
    await tx.insert(endUsers).values({ id: deviceId }).onConflictDoNothing();

    // Conversations: one per bot is shown, so fold same-bot threads into the account's thread.
    await tx.execute(sql`
      UPDATE messages m SET conversation_id = p.id
      FROM conversations d
      JOIN LATERAL (
        SELECT id FROM conversations WHERE end_user_id = ${primary} AND bot_id = d.bot_id ORDER BY updated_at DESC LIMIT 1
      ) p ON true
      WHERE d.end_user_id = ${deviceId} AND m.conversation_id = d.id`);
    await tx.execute(sql`
      UPDATE conversations p SET updated_at = GREATEST(p.updated_at, d.updated_at)
      FROM conversations d WHERE d.end_user_id = ${deviceId} AND p.end_user_id = ${primary} AND p.bot_id = d.bot_id`);
    await tx.execute(sql`
      DELETE FROM conversations d WHERE d.end_user_id = ${deviceId}
        AND EXISTS (SELECT 1 FROM conversations p WHERE p.end_user_id = ${primary} AND p.bot_id = d.bot_id)`);
    await tx.execute(sql`UPDATE conversations SET end_user_id = ${primary} WHERE end_user_id = ${deviceId}`);

    for (const table of ["memories", "credit_ledger", "media_assets", "events", "age_checks", "channel_identities"]) {
      await tx.execute(sql`UPDATE ${sql.identifier(table)} SET end_user_id = ${primary} WHERE end_user_id = ${deviceId}`);
    }

    // Relationship state (PK bot_id,end_user_id): keep the better of the two.
    await tx.execute(sql`
      INSERT INTO relationship_state (bot_id, end_user_id, xp, level, affection, streak_days, last_active_date)
      SELECT bot_id, ${primary}, xp, level, affection, streak_days, last_active_date FROM relationship_state WHERE end_user_id = ${deviceId}
      ON CONFLICT (bot_id, end_user_id) DO UPDATE SET
        xp = GREATEST(relationship_state.xp, EXCLUDED.xp),
        level = GREATEST(relationship_state.level, EXCLUDED.level),
        affection = GREATEST(relationship_state.affection, EXCLUDED.affection),
        streak_days = GREATEST(relationship_state.streak_days, EXCLUDED.streak_days),
        last_active_date = GREATEST(relationship_state.last_active_date, EXCLUDED.last_active_date)`);
    await tx.execute(sql`DELETE FROM relationship_state WHERE end_user_id = ${deviceId}`);

    // 18+ attestation / age verification: carry the most recent onto the account.
    await tx.execute(sql`
      UPDATE end_users p SET
        adult_attested_at = CASE WHEN d.adult_attested_at IS NOT NULL AND (p.adult_attested_at IS NULL OR d.adult_attested_at > p.adult_attested_at) THEN d.adult_attested_at ELSE p.adult_attested_at END,
        terms_version = CASE WHEN d.adult_attested_at IS NOT NULL AND (p.adult_attested_at IS NULL OR d.adult_attested_at > p.adult_attested_at) THEN d.terms_version ELSE p.terms_version END,
        age_verified_at = GREATEST(p.age_verified_at, d.age_verified_at)
      FROM end_users d WHERE p.id = ${primary} AND d.id = ${deviceId}`);
    await tx.update(endUsers).set({ accountId }).where(eq(endUsers.id, deviceId));
  });
}

// ---------------------------------------------------------------------------
// Welcome credits (one grant per verified email, ever)
// ---------------------------------------------------------------------------
/** Claims the per-email welcome slot. Returns true only the first time for that email. */
export async function claimWelcome(email: string): Promise<boolean> {
  const db = await getDb();
  const r = await db.insert(fanWelcomeClaims).values({ emailHash: emailHash(email) }).onConflictDoNothing().returning();
  return r.length > 0;
}
export async function releaseWelcome(email: string) {
  const db = await getDb();
  await db.delete(fanWelcomeClaims).where(eq(fanWelcomeClaims.emailHash, emailHash(email)));
}

// ---------------------------------------------------------------------------
// Anonymous login wall
// ---------------------------------------------------------------------------
/** Counts one anonymous message; false once this device used its free allowance. */
export async function consumeAnonMessage(deviceId: string): Promise<boolean> {
  const limit = FAN_ANON_MESSAGE_LIMIT();
  const db = await getDb();
  await db.insert(endUsers).values({ id: deviceId }).onConflictDoNothing();
  const r = await db
    .update(endUsers)
    .set({ anonMessageCount: sql`${endUsers.anonMessageCount} + 1` })
    .where(and(eq(endUsers.id, deviceId), lt(endUsers.anonMessageCount, limit)))
    .returning({ n: endUsers.anonMessageCount });
  return r.length > 0;
}

export async function anonMessagesLeft(deviceId: string | null): Promise<number> {
  const limit = FAN_ANON_MESSAGE_LIMIT();
  if (!deviceId) return limit;
  const db = await getDb();
  const [row] = await db.select({ n: endUsers.anonMessageCount }).from(endUsers).where(eq(endUsers.id, deviceId));
  return Math.max(0, limit - (row?.n ?? 0));
}

export function loginRequired(message = "Sign in with your email to keep chatting. It's free.") {
  return Response.json({ error: LOGIN_REQUIRED_ERROR, message }, { status: 401 });
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------
/**
 * Deletes the account's personal data (chats, memories, relationship state, photos/videos records,
 * analytics events, age-check records, channel links, sessions, login tokens) and anonymizes what
 * must be kept: the credit ledger (financial record) is re-keyed to an opaque id and the account
 * row is tombstoned with its email removed. The HMAC'd email stays in fan_welcome_claims so a
 * re-signup can't farm a second welcome grant.
 */
export async function deleteFanAccount(accountId: string) {
  const db = await getDb();
  const [account] = await db.select().from(fanAccounts).where(eq(fanAccounts.id, accountId));
  if (!account || account.deletedAt) return;
  const devices = await db.select({ id: endUsers.id }).from(endUsers).where(eq(endUsers.accountId, accountId));
  const ids = [...new Set([account.primaryEndUserId, ...devices.map((d) => d.id)])];
  const tomb = `deleted_${accountId}`;
  await db.transaction(async (tx) => {
    const convs = await tx.select({ id: schema.conversations.id }).from(schema.conversations).where(inArray(schema.conversations.endUserId, ids));
    if (convs.length) await tx.delete(schema.messages).where(inArray(schema.messages.conversationId, convs.map((c) => c.id)));
    await tx.delete(schema.conversations).where(inArray(schema.conversations.endUserId, ids));
    await tx.delete(schema.memories).where(inArray(schema.memories.endUserId, ids));
    await tx.delete(schema.relationshipState).where(inArray(schema.relationshipState.endUserId, ids));
    await tx.delete(schema.mediaAssets).where(inArray(schema.mediaAssets.endUserId, ids));
    await tx.delete(schema.events).where(inArray(schema.events.endUserId, ids));
    await tx.delete(schema.ageChecks).where(inArray(schema.ageChecks.endUserId, ids));
    await tx.delete(schema.channelIdentities).where(inArray(schema.channelIdentities.endUserId, ids));
    await tx.update(schema.creditLedger).set({ endUserId: tomb }).where(inArray(schema.creditLedger.endUserId, ids));
    await tx.delete(endUsers).where(inArray(endUsers.id, ids));
    await tx.delete(fanSessions).where(eq(fanSessions.accountId, accountId));
    await tx.delete(fanLoginTokens).where(eq(fanLoginTokens.email, account.email));
    await tx
      .update(fanAccounts)
      .set({ email: `${tomb}@deleted.invalid`, deletedAt: new Date(), primaryEndUserId: tomb })
      .where(eq(fanAccounts.id, accountId));
  });
}
