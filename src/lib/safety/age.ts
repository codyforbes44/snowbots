import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import { modelChain } from "@/lib/ai/router";
import type { AgeProvider, AgeResult } from "./age-providers/types";
import { mockAgeProvider } from "./age-providers/mock";
import { matureImageModerationConfigured } from "./mature-image";

/**
 * Age assurance for the Mature tier (fails closed).
 *
 *   AGE_VERIFICATION_PROVIDER=mock|<vendor>   unset = Mature is unavailable to everyone
 *   AGE_VERIFICATION_TTL_DAYS=365             re-verify after this long
 *
 * "mock" is refused in production builds so a misconfiguration can never wave users through.
 * Only the outcome is stored (end_users.age_verified_at + age_checks); no PII.
 */

const { ageChecks, endUsers } = schema;

const PROVIDERS: Record<string, AgeProvider> = {
  mock: mockAgeProvider,
};

export function ageProvider(): AgeProvider | null {
  const id = process.env.AGE_VERIFICATION_PROVIDER?.trim();
  if (!id) return null;
  if (id === "mock" && process.env.NODE_ENV === "production") {
    console.error("[age] AGE_VERIFICATION_PROVIDER=mock is not allowed in production; Mature stays locked");
    return null;
  }
  return PROVIDERS[id] ?? null;
}

const ttlMs = () => Math.max(1, Number(process.env.AGE_VERIFICATION_TTL_DAYS ?? 365)) * 24 * 3600_000;

/** Prevent open redirects: only same-origin relative paths. */
export function safeReturnPath(p: string | null | undefined): string {
  if (!p || !p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/";
  return p.slice(0, 500);
}

export async function isAgeVerified(endUserId: string | null | undefined): Promise<boolean> {
  if (!endUserId) return false;
  const db = await getDb();
  const [u] = await db.select({ at: endUsers.ageVerifiedAt }).from(endUsers).where(eq(endUsers.id, endUserId));
  return Boolean(u?.at && Date.now() - u.at.getTime() < ttlMs());
}

/**
 * Whether the Mature tier can operate at all: needs an age provider AND an adult-permitted
 * chat model chain. Used to gate both the creator toggle and the public chat.
 */
export function matureReadiness() {
  const provider = ageProvider();
  const chatModels = modelChain("mature", "balanced").length > 0 || modelChain("mature", "fast").length > 0;
  const images = Boolean(process.env.MEDIA_CHAIN_MATURE) && Boolean(process.env.COMFY_API_KEY) && matureImageModerationConfigured();
  return { ready: Boolean(provider) && chatModels, provider: provider?.label ?? null, chatModels, images };
}

export async function startAgeCheck(opts: { endUserId: string; returnPath: string; origin: string }) {
  const provider = ageProvider();
  if (!provider) return { ok: false as const, error: "Age verification is not available yet." };
  const db = await getDb();
  await db.insert(endUsers).values({ id: opts.endUserId }).onConflictDoNothing();
  const checkId = newId("agechk");
  const returnPath = safeReturnPath(opts.returnPath);
  await db.insert(ageChecks).values({ id: checkId, endUserId: opts.endUserId, provider: provider.id, returnPath });
  const { redirectUrl, providerRef } = await provider.start({
    checkId,
    endUserId: opts.endUserId,
    returnUrl: `${opts.origin}/api/age/return?check=${checkId}`,
    webhookUrl: `${opts.origin}/api/age/webhook/${provider.id}`,
  });
  if (providerRef) await db.update(ageChecks).set({ providerRef }).where(eq(ageChecks.id, checkId));
  return { ok: true as const, checkId, redirectUrl };
}

/** Applies a verified vendor result. Idempotent; a final status is never overwritten. */
export async function completeAgeCheck(providerId: string, result: AgeResult) {
  const db = await getDb();
  const where = result.checkId
    ? and(eq(ageChecks.id, result.checkId), eq(ageChecks.provider, providerId))
    : result.providerRef
      ? and(eq(ageChecks.provider, providerId), eq(ageChecks.providerRef, result.providerRef))
      : null;
  if (!where) return null;
  const [check] = await db.select().from(ageChecks).where(where);
  if (!check) return null;
  if (check.status !== "pending" || result.outcome === "pending") return check;

  const now = new Date();
  await db.update(ageChecks).set({ status: result.outcome, method: result.method ?? null, completedAt: now }).where(eq(ageChecks.id, check.id));
  if (result.outcome === "verified") {
    await db.update(endUsers).set({ ageVerifiedAt: now }).where(eq(endUsers.id, check.endUserId));
  }
  console.log("[age] check completed", { check: check.id, provider: providerId, outcome: result.outcome, method: result.method });
  return { ...check, status: result.outcome };
}

export async function getAgeCheck(checkId: string) {
  const db = await getDb();
  const [check] = await db.select().from(ageChecks).where(eq(ageChecks.id, checkId));
  return check ?? null;
}
