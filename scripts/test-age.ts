// Headless tests for Phase E age assurance + Mature gating (no network, dev mock provider).
// Run: npx tsx --conditions=react-server scripts/test-age.ts
process.env.PGLITE_DIR = "./.data/test-pglite-age";
process.env.MEDIA_DIR = "./.data/test-media-age";
delete process.env.AGE_VERIFICATION_PROVIDER;
delete process.env.OPENROUTER_API_KEY;

async function main() {
  const age = await import("@/lib/safety/age");
  const { createBot, getBotById } = await import("@/lib/services/bots");
  const { prepareTurn } = await import("@/lib/chat/engine");
  const { getDb, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const env = process.env as Record<string, string | undefined>;

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };

  console.log("fails closed");
  assert(!age.matureReadiness().ready && age.ageProvider() === null, "no provider configured → Mature unavailable");
  env.AGE_VERIFICATION_PROVIDER = "mock";
  assert(!age.matureReadiness().ready, "provider alone isn't enough (no adult-permitted chat models)");
  env.MODELS_MATURE_BALANCED = "some/adult-permitted-model";
  assert(age.matureReadiness().ready, "provider + adult chat models → ready");
  const prevEnv = env.NODE_ENV;
  env.NODE_ENV = "production";
  assert(age.ageProvider() === null && !age.matureReadiness().ready, "mock provider is refused in production");
  env.NODE_ENV = prevEnv;
  env.AGE_VERIFICATION_PROVIDER = "unknown-vendor";
  assert(age.ageProvider() === null, "unknown vendor id → no provider");
  env.AGE_VERIFICATION_PROVIDER = "mock";

  console.log("return paths");
  assert(age.safeReturnPath("//evil.com/x") === "/", "protocol-relative URL rejected");
  assert(age.safeReturnPath("https://evil.com") === "/", "absolute URL rejected");
  assert(age.safeReturnPath("/\\evil.com") === "/", "backslash trick rejected");
  assert(age.safeReturnPath("/b/aurora") === "/b/aurora", "same-origin path kept");

  console.log("Mature chat gate");
  const botId = await createBot({
    name: "Mature Test",
    tagline: "t",
    contentTier: "mature",
    persona: { personality: "Flirty", backstory: "x", speakingStyle: "x", greeting: "Hi", exampleDialogue: "", boundaries: "" },
  });
  const bot = (await getBotById(botId))!;
  const user = `usr_age_${Date.now()}`;
  let turn = await prepareTurn({ bot, endUserId: user, message: "hi", channel: "web" });
  assert(turn.kind === "static" && turn.status === 403, "unverified visitor gets 403, no model call");
  const db = await getDb();
  const msgs = await db.select().from(schema.conversations).where(eq(schema.conversations.endUserId, user));
  assert(msgs.length === 0, "nothing is stored for an unverified visitor");
  turn = await prepareTurn({ bot, endUserId: user, message: "hi", channel: "manychat" });
  assert(turn.kind === "static" && turn.status === 403, "Mature never runs on DM channels");

  console.log("verification flow");
  const start = await age.startAgeCheck({ endUserId: user, returnPath: "/b/mature-test", origin: "http://localhost:3000" });
  assert(start.ok && start.redirectUrl.startsWith("/age/mock?check="), "start → simulator URL");
  if (!start.ok) return;
  assert(!(await age.completeAgeCheck("other", { checkId: start.checkId, outcome: "verified" })), "result from a different provider is ignored");
  assert(!(await age.isAgeVerified(user)), "still unverified");
  await age.completeAgeCheck("mock", { checkId: start.checkId, outcome: "verified", method: "dev_mock" });
  assert(await age.isAgeVerified(user), "verified after a passing result");
  await age.completeAgeCheck("mock", { checkId: start.checkId, outcome: "failed" });
  const check = await age.getAgeCheck(start.checkId);
  assert(check?.status === "verified" && check.method === "dev_mock", "final status is never overwritten (replay-safe)");
  turn = await prepareTurn({ bot, endUserId: user, message: "hi", channel: "web" });
  assert(turn.kind !== "static", "verified adult can chat");

  console.log("failure + expiry");
  const u2 = `usr_age2_${Date.now()}`;
  const s2 = await age.startAgeCheck({ endUserId: u2, returnPath: "/", origin: "http://localhost:3000" });
  if (s2.ok) await age.completeAgeCheck("mock", { checkId: s2.checkId, outcome: "failed" });
  assert(!(await age.isAgeVerified(u2)), "failed check grants nothing");
  await db.update(schema.endUsers).set({ ageVerifiedAt: new Date(Date.now() - 400 * 24 * 3600_000) }).where(eq(schema.endUsers.id, user));
  assert(!(await age.isAgeVerified(user)), "verification expires after AGE_VERIFICATION_TTL_DAYS (365)");

  console.log("standard bots unaffected");
  const sBot = await createBot({
    name: "SFW Test",
    tagline: "t",
    persona: { personality: "Kind", backstory: "x", speakingStyle: "x", greeting: "Hi", exampleDialogue: "", boundaries: "" },
  });
  turn = await prepareTurn({ bot: (await getBotById(sBot))!, endUserId: `usr_s_${Date.now()}`, message: "hi", channel: "web" });
  assert(turn.kind !== "static", "Standard bots never ask for age verification");

  console.log("\nAge assurance: all checks passed ✅");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
