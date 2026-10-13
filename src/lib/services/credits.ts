import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { rateLimit } from "@/lib/rate-limit";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";

const { creditLedger } = schema;

/** Granted once per verified fan account (email). Anonymous fans get ANON_TRIAL_CREDITS instead. */
export const WELCOME_CREDITS = Number(process.env.WELCOME_CREDITS ?? 5);
/** Max welcome grants per client IP per 24h (cookie clearing can't farm past this). */
export const WELCOME_GRANTS_PER_IP_PER_DAY = Number(process.env.WELCOME_GRANTS_PER_IP_PER_DAY ?? 2);
/** Global ceiling on welcome grants per 24h, bounding worst-case provider spend. 0 disables grants. */
export const WELCOME_GRANTS_PER_DAY = Number(process.env.WELCOME_GRANTS_PER_DAY ?? 300);
export const PHOTO_COST = {
  standard: Number(process.env.PHOTO_COST_STANDARD ?? 5),
  premium: Number(process.env.PHOTO_COST_PREMIUM ?? 10),
  edit: Number(process.env.PHOTO_COST_EDIT ?? process.env.PHOTO_COST_STANDARD ?? 5),
  /** 5s image-to-video clip (Kling/Grok cost ~10-30x a photo). Ledger reason stays photo_debit so refunds share one path. */
  video: Number(process.env.VIDEO_COST ?? 20),
} as const;

async function requestIp(): Promise<string | null> {
  try {
    const h = await headers();
    return h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  } catch {
    return null; // outside a request (scripts, background jobs)
  }
}

/** Free trial balance for signed-out fans (default 0: sign in to get WELCOME_CREDITS). */
export const ANON_TRIAL_CREDITS = () => Number(process.env.ANON_TRIAL_CREDITS ?? 0);

/** Global + per-IP caps (backstop on top of one-grant-per-email). */
async function underWelcomeCaps(): Promise<boolean> {
  if (WELCOME_GRANTS_PER_DAY <= 0) return false;
  const db = await getDb();
  const since = new Date(Date.now() - 24 * 3600_000);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(creditLedger)
    .where(and(eq(creditLedger.reason, "welcome_grant"), gte(creditLedger.createdAt, since)));
  if (n >= WELCOME_GRANTS_PER_DAY) return false;
  const ip = await requestIp();
  if (ip && !(await rateLimit(`welcome:ip:${ip}`, { limit: WELCOME_GRANTS_PER_IP_PER_DAY, windowMs: 24 * 3600_000 }))) return false;
  return true;
}

/**
 * Grants the one-time free balance (idempotent via unique (ref_id, reason)).
 * - Verified fan account (endUserId is the account's primary id): WELCOME_CREDITS, once per
 *   email address ever (fan_welcome_claims survives account deletion).
 * - Anonymous fan: ANON_TRIAL_CREDITS (default 0), once per device id.
 * Both are still capped per client IP and globally per 24h; over a cap the fan simply starts at 0
 * (verified accounts are retried on a later visit).
 */
export async function ensureWelcomeGrant(endUserId: string) {
  const db = await getDb();
  const { verifiedAccountFor, claimWelcome, releaseWelcome } = await import("@/lib/fan/accounts");
  const account = await verifiedAccountFor(endUserId);
  const amount = account ? WELCOME_CREDITS : ANON_TRIAL_CREDITS();
  if (amount <= 0) return;
  const refId = account ? `welcome:acct:${account.id}` : `welcome:${endUserId}`;
  const [existing] = await db
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(and(eq(creditLedger.refId, refId), eq(creditLedger.reason, "welcome_grant")));
  if (existing) return;
  if (!(await underWelcomeCaps())) return;
  if (account && !(await claimWelcome(account.email))) return; // this email already got its grant
  try {
    await db
      .insert(creditLedger)
      .values({ id: newId("cred"), endUserId, delta: amount, reason: "welcome_grant", refId })
      .onConflictDoNothing();
  } catch (err) {
    if (account) await releaseWelcome(account.email);
    throw err;
  }
}

export async function getBalance(endUserId: string): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ balance: sql<number>`coalesce(sum(${creditLedger.delta}), 0)::int` })
    .from(creditLedger)
    .where(eq(creditLedger.endUserId, endUserId));
  return row?.balance ?? 0;
}

export type DebitResult = { ok: true; balance: number } | { ok: false; balance: number };

/**
 * Atomically debits credits. A per-user advisory lock serializes concurrent debits so the
 * balance can never go negative; (ref_id, reason) uniqueness makes retries idempotent.
 */
export async function debit(
  endUserId: string,
  botId: string,
  amount: number,
  refId: string,
  reason: "photo_debit" | "photo_unlock" = "photo_debit",
): Promise<DebitResult> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${endUserId}))`);
    const [row] = await tx
      .select({ balance: sql<number>`coalesce(sum(${creditLedger.delta}), 0)::int` })
      .from(creditLedger)
      .where(eq(creditLedger.endUserId, endUserId));
    const balance = row?.balance ?? 0;
    if (balance < amount) return { ok: false as const, balance };
    const inserted = await tx
      .insert(creditLedger)
      .values({ id: newId("cred"), endUserId, botId, delta: -amount, reason, refId })
      .onConflictDoNothing()
      .returning({ id: creditLedger.id });
    // Retry of an already-charged refId: succeed without charging again.
    return { ok: true as const, balance: inserted.length ? balance - amount : balance };
  });
}

/** Refunds a prior debit for `refId` (no-op if there was no debit or it was already refunded). */
export async function refund(refId: string) {
  const db = await getDb();
  const [debitRow] = await db
    .select()
    .from(creditLedger)
    .where(and(eq(creditLedger.refId, refId), eq(creditLedger.reason, "photo_debit")));
  if (!debitRow) return;
  await db
    .insert(creditLedger)
    .values({
      id: newId("cred"),
      endUserId: debitRow.endUserId,
      botId: debitRow.botId,
      delta: -debitRow.delta,
      reason: "photo_refund",
      refId,
    })
    .onConflictDoNothing();
}
