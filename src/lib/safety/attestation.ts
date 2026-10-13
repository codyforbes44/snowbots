import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

/**
 * 18+ self-attestation gate (fans). Sits in FRONT of real age verification (src/lib/safety/age.ts),
 * which still applies to Mature bots. Bump TERMS_VERSION when /terms changes materially: fans who
 * accepted an older version are asked again.
 */
export const TERMS_VERSION = process.env.TERMS_VERSION ?? "2026-10-12";
export const ATTESTATION_REQUIRED_ERROR = "age_attestation_required";

export async function isAttested(endUserId: string | null | undefined): Promise<boolean> {
  if (!endUserId) return false;
  const db = await getDb();
  const [row] = await db
    .select({ at: schema.endUsers.adultAttestedAt, v: schema.endUsers.termsVersion })
    .from(schema.endUsers)
    .where(eq(schema.endUsers.id, endUserId));
  return Boolean(row?.at && row.v === TERMS_VERSION);
}

/** Records the confirmation (idempotent; re-attesting refreshes timestamp + version). */
export async function recordAttestation(endUserId: string, at = new Date()) {
  const db = await getDb();
  await db
    .insert(schema.endUsers)
    .values({ id: endUserId, adultAttestedAt: at, termsVersion: TERMS_VERSION })
    .onConflictDoUpdate({ target: schema.endUsers.id, set: { adultAttestedAt: at, termsVersion: TERMS_VERSION } });
}

/** Standard 403 for routes that require the attestation. */
export function attestationRequired() {
  return Response.json(
    { error: ATTESTATION_REQUIRED_ERROR, message: "Please confirm you're 18 or older and accept the Terms to continue." },
    { status: 403 },
  );
}
