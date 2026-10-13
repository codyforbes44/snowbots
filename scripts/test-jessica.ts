// Headless tests: Jessica seed (idempotent), persona prompt, mock chat turn, welcome-credit caps,
// rate-limit fallback. Run: npm run test:jessica
process.env.PGLITE_DIR = "./.data/test-pglite-jessica";
process.env.MEDIA_DIR = "./.data/test-media-jessica";
process.env.WELCOME_GRANTS_PER_DAY = "3";
process.env.WELCOME_GRANTS_PER_IP_PER_DAY = "2";
delete process.env.DATABASE_URL;
delete process.env.OPENROUTER_API_KEY;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
export {};

import { execFileSync } from "node:child_process";

let failed = 0;
function assert(cond: unknown, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}

async function main() {
  console.log("seed (twice, must be idempotent)");
  const run = () =>
    execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/seed-jessica.ts", "--publish"], {
      env: process.env,
      encoding: "utf8",
    });
  const first = run();
  const second = run();
  assert(/created bot jessica/.test(first), "first run creates the bot");
  assert(/persona unchanged/.test(second) && /already present/.test(second), "second run changes nothing");

  const { eq } = await import("drizzle-orm");
  const { getDb, schema } = await import("@/lib/db");
  const { getBotBySlug } = await import("@/lib/services/bots");
  const db = await getDb();
  const bot = await getBotBySlug("jessica");
  assert(bot?.published && bot.contentTier === "standard", "bot is published and SFW (standard tier)");
  const versions = await db.select().from(schema.botVersions).where(eq(schema.botVersions.botId, bot!.id));
  const sheets = await db.select().from(schema.characterSheets).where(eq(schema.characterSheets.botId, bot!.id));
  const kn = await db.select().from(schema.botKnowledge).where(eq(schema.botKnowledge.botId, bot!.id));
  assert(versions.length === 1, "exactly one persona version");
  assert(sheets.length === 1 && /jet-black/.test(sheets[0].identityBlock) && /green eyes/.test(sheets[0].identityBlock), "one v2 character sheet (jet-black, green eyes)");
  assert(/freckles/.test(sheets[0].identityBlock) && !/hazel|ash|balayage/i.test(sheets[0].identityBlock), "sheet has freckles, no retired look");
  assert(kn.length >= 5, `knowledge chunks stored (${kn.length})`);

  console.log("chat turn (mock model)");
  const { prepareTurn } = await import("@/lib/chat/engine");
  const turn = await prepareTurn({ bot: bot!, endUserId: "usr_jessicatest1", message: "Where do you live? Tell me about SnowGlo and Creator Services", channel: "web" });
  assert(turn.kind === "llm", "turn reaches the model");
  if (turn.kind === "llm") {
    const sys = turn.system;
    assert(/You are Jessica Snow/.test(sys), "system prompt is Jessica");
    assert(/Dallas/.test(sys) && /University of Florida/.test(sys), "Dallas + UF in prompt");
    assert(/do not live in Los Angeles/i.test(sys), "explicit not-LA correction present");
    assert(/Signal, Current and Midnight/.test(sys) && /snowglo\.me/.test(sys), "knows SnowGlo + Creator Services tiers");
    assert(/December 1, 2026/.test(sys), "knows the Dec 1 app launch");
    assert(/Content rating: SFW/.test(sys), "SFW rules applied");
    const { generateText } = await import("ai");
    const out = await generateText({ model: turn.model, system: sys, messages: turn.messages, maxSteps: 1 });
    assert(out.text.length > 0, `mock reply: ${out.text.slice(0, 80)}`);
  }

  console.log("welcome credits caps (anonymous trial path, same caps as account grants)");
  process.env.ANON_TRIAL_CREDITS = "5";
  const credits = await import("@/lib/services/credits");
  for (const u of ["usr_w1", "usr_w2", "usr_w3", "usr_w4"]) await credits.ensureWelcomeGrant(u);
  await credits.ensureWelcomeGrant("usr_w1");
  const bal = await Promise.all(["usr_w1", "usr_w2", "usr_w3", "usr_w4"].map(credits.getBalance));
  assert(bal[0] === credits.WELCOME_CREDITS, `first user gets ${credits.WELCOME_CREDITS} once (re-grant ignored)`);
  assert(credits.WELCOME_CREDITS === 5, "default WELCOME_CREDITS is 5");
  assert(bal[3] === 0, "global daily cap stops further grants");

  console.log("rate limit (memory fallback)");
  const { rateLimit, rateLimitBackend } = await import("@/lib/rate-limit");
  assert(rateLimitBackend() === "memory", "memory backend without Upstash env");
  const r = [];
  for (let i = 0; i < 3; i++) r.push(await rateLimit("t:x", { limit: 2, windowMs: 60_000 }));
  assert(r[0] && r[1] && !r[2], "limit enforced");

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
