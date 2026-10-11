import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";

const { creditLedger } = schema;

export const WELCOME_CREDITS = Number(process.env.WELCOME_CREDITS ?? 25);
export const PHOTO_COST = {
  standard: Number(process.env.PHOTO_COST_STANDARD ?? 5),
  premium: Number(process.env.PHOTO_COST_PREMIUM ?? 10),
  edit: Number(process.env.PHOTO_COST_EDIT ?? process.env.PHOTO_COST_STANDARD ?? 5),
  /** 5s image-to-video clip (Kling/Grok cost ~10-30x a photo). Ledger reason stays photo_debit so refunds share one path. */
  video: Number(process.env.VIDEO_COST ?? 20),
} as const;

/** Grants the one-time welcome balance (idempotent via unique (ref_id, reason)). */
export async function ensureWelcomeGrant(endUserId: string) {
  const db = await getDb();
  await db
    .insert(creditLedger)
    .values({ id: newId("cred"), endUserId, delta: WELCOME_CREDITS, reason: "welcome_grant", refId: `welcome:${endUserId}` })
    .onConflictDoNothing();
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
