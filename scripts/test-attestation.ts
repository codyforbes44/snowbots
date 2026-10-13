// Unit tests for the 18+ self-attestation gate (PGlite). Run: npm run test:attestation
process.env.PGLITE_DIR = "./.data/test-pglite-attest";
delete process.env.DATABASE_URL;
delete process.env.TERMS_VERSION;
export {};

let failed = 0;
const assert = (c: unknown, m: string) => (c ? console.log(`  ✓ ${m}`) : (failed++, console.error(`  ✗ ${m}`)));

async function main() {
  const { eq } = await import("drizzle-orm");
  const { getDb, schema } = await import("@/lib/db");
  const a = await import("@/lib/safety/attestation");
  const { ensureEndUser } = await import("@/lib/services/conversations");
  const db = await getDb();

  console.log("attestation state");
  assert(!(await a.isAttested(undefined)), "no cookie → not attested");
  assert(!(await a.isAttested("usr_unknown")), "unknown fan → not attested");
  await ensureEndUser("usr_fan1");
  assert(!(await a.isAttested("usr_fan1")), "existing fan without confirmation → not attested");
  await a.recordAttestation("usr_fan1");
  assert(await a.isAttested("usr_fan1"), "after confirmation → attested");
  const [row] = await db.select().from(schema.endUsers).where(eq(schema.endUsers.id, "usr_fan1"));
  assert(row.adultAttestedAt instanceof Date && row.termsVersion === a.TERMS_VERSION, `timestamp + terms version stored (${row.termsVersion})`);
  await a.recordAttestation("usr_new");
  assert(await a.isAttested("usr_new"), "confirmation creates the end_user row if missing");
  await a.recordAttestation("usr_fan1");
  const rows = await db.select().from(schema.endUsers).where(eq(schema.endUsers.id, "usr_fan1"));
  assert(rows.length === 1, "re-attesting is idempotent");

  console.log("terms version bump");
  await db.update(schema.endUsers).set({ termsVersion: "2000-01-01" }).where(eq(schema.endUsers.id, "usr_fan1"));
  assert(!(await a.isAttested("usr_fan1")), "older terms version → asked again");

  console.log("403 response");
  const res = a.attestationRequired();
  const body = (await res.json()) as { error: string };
  assert(res.status === 403 && body.error === "age_attestation_required", "clear 403 error code");

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
