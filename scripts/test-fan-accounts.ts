// Headless tests for fan magic-link accounts: link request/verify, expiry + reuse, merge without
// data loss, single welcome grant, anon login wall, unlock gating, host validation and deletion.
// Run: npm run test:fan
process.env.PGLITE_DIR = "./.data/test-pglite-fan";
process.env.MEDIA_DIR = "./.data/test-media-fan";
process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
process.env.APP_HOSTS = "localhost,127.0.0.1,snowbots.example";
process.env.WELCOME_CREDITS = "5";
process.env.FAN_ANON_MESSAGE_LIMIT = "3";
delete process.env.ANON_TRIAL_CREDITS;
delete process.env.RESEND_API_KEY;
delete process.env.DATABASE_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
export {};

let failed = 0;
const assert = (c: unknown, m: string) => (c ? console.log(`  ✓ ${m}`) : (failed++, console.error(`  ✗ ${m}`)));

class Browser {
  store = new Map<string, string>();
  constructor(uid?: string) {
    if (uid) this.store.set("sb_uid", uid);
  }
  get(name: string) {
    const value = this.store.get(name);
    return value === undefined ? undefined : { name, value };
  }
  set(name: string, value: string) {
    this.store.set(name, value);
    return this;
  }
  delete(name: string) {
    this.store.delete(name);
    return this;
  }
}
type Mail = { to: string; subject: string; text: string };
const mailbox: Mail[] = [];
(globalThis as { __sbTestMailbox?: Mail[] }).__sbTestMailbox = mailbox;
const asBrowser = (b: Browser) => ((globalThis as { __sbTestCookies?: unknown }).__sbTestCookies = b);
const lastLink = () => mailbox.at(-1)?.text.match(/https?:\/\/\S+/)?.[0] ?? "";
const tokenOf = (link: string) => decodeURIComponent(new URL(link).searchParams.get("token") ?? "");

async function main() {
  const { eq, sql } = await import("drizzle-orm");
  const { getDb, schema } = await import("@/lib/db");
  const fan = await import("@/lib/fan/accounts");
  const hosts = await import("@/lib/fan/hosts");
  const credits = await import("@/lib/services/credits");
  const { recordAttestation, isAttested } = await import("@/lib/safety/attestation");
  const { getOrCreateConversation, appendMessage, getHistory } = await import("@/lib/services/conversations");
  const db = await getDb();
  const host = "localhost:3000";

  console.log("magic link request");
  const bad = await fan.requestFanLogin({ email: "nope", host, ip: "1.1.1.1" });
  assert(!bad.ok, "invalid email rejected");
  const r1 = await fan.requestFanLogin({ email: "Fan@Example.com ", host, ip: "1.1.1.1", returnPath: "/b/jessica" });
  const r2 = await fan.requestFanLogin({ email: "never-seen@example.com", host, ip: "1.1.1.2" });
  assert(r1.ok && r2.ok && r1.message === r2.message, "same response for any email (no account-existence leak)");
  assert(mailbox.length === 2 && mailbox[0].to === "fan@example.com", "email normalized and sent via mock sender");
  const [stored] = await db.select().from(schema.fanLoginTokens).where(eq(schema.fanLoginTokens.email, "fan@example.com"));
  const link1 = mailbox[0].text.match(/https?:\/\/\S+/)![0];
  assert(stored.id !== tokenOf(link1) && stored.id.length > 20, "only the token hash is stored");
  const ttl = stored.expiresAt.getTime() - stored.createdAt.getTime();
  assert(ttl > 14 * 60_000 && ttl <= 15 * 60_000 + 5000, "token expires in ~15 minutes");
  assert(link1.startsWith("http://localhost:3000/account/confirm?token="), "link uses the trusted request host");

  console.log("host validation");
  assert((await hosts.trustedBaseForHost("evil.com")) === null, "unknown host rejected");
  assert((await hosts.trustedBaseForHost("snowbots.example")) === "https://snowbots.example", "APP_HOSTS host accepted (https)");
  assert((await hosts.trustedBaseForHost("evil.com:443")) === null, "port on non-local host rejected");
  await db.insert(schema.domains).values({ hostname: "chat.brand.test", botId: "bot_x", verified: true }).onConflictDoNothing();
  await db.insert(schema.domains).values({ hostname: "pending.brand.test", botId: "bot_x", verified: false }).onConflictDoNothing();
  assert((await hosts.trustedBaseForHost("chat.brand.test")) === "https://chat.brand.test", "verified custom domain accepted");
  assert((await hosts.trustedBaseForHost("pending.brand.test")) === null, "unverified custom domain rejected");
  mailbox.length = 0;
  await fan.requestFanLogin({ email: "spoof@example.com", host: "evil.com", ip: "1.1.1.3" });
  assert(lastLink().startsWith("http://localhost:3000/"), "spoofed Host falls back to NEXT_PUBLIC_APP_URL");
  await fan.requestFanLogin({ email: "brand@example.com", host: "chat.brand.test", ip: "1.1.1.3" });
  assert(lastLink().startsWith("https://chat.brand.test/account/confirm"), "custom-domain link stays on the custom domain");
  const brandTok = tokenOf(lastLink());
  asBrowser(new Browser("usr_brand1"));
  assert(!(await fan.verifyFanLogin(brandTok, { host: "localhost:3000" })).ok, "link can't be redeemed on a different host");

  console.log("rate limits");
  let limited = 0;
  for (let i = 0; i < 7; i++) {
    const r = await fan.requestFanLogin({ email: "spam@example.com", host, ip: `9.9.9.${i}` });
    if (r.ok && r.message === fan.GENERIC_SENT) limited++;
  }
  const spamTokens = await db.select().from(schema.fanLoginTokens).where(eq(schema.fanLoginTokens.email, "spam@example.com"));
  assert(spamTokens.length === 5 && limited === 7, "per-email limit (5/h) silently drops extras");
  let ipBlocked = false;
  for (let i = 0; i < 12; i++) {
    const r = await fan.requestFanLogin({ email: `ip${i}@example.com`, host, ip: "8.8.8.8" });
    if (!r.ok) ipBlocked = true;
  }
  assert(ipBlocked, "per-IP limit (10/h) enforced");

  console.log("anonymous device data");
  const devA = "usr_deva1";
  const browserA = new Browser(devA);
  asBrowser(browserA);
  await recordAttestation(devA);
  assert((await fan.getFanContext()).loggedIn === false && (await fan.getFanId()) === devA, "anonymous fan resolves to device id");
  assert(!(await fan.isFanLoggedIn()), "isFanLoggedIn false when signed out");
  await credits.ensureWelcomeGrant(devA);
  assert((await credits.getBalance(devA)) === 0, "anonymous fans get 0 welcome credits by default");
  const convA = await getOrCreateConversation("bot_j", devA);
  await appendMessage(convA.id, { role: "user", content: "hi from device A" });
  await appendMessage(convA.id, { role: "assistant", content: "hey A" });
  await db.insert(schema.memories).values({ id: "mem_a", botId: "bot_j", endUserId: devA, content: "likes skiing" });
  await db.insert(schema.relationshipState).values({ botId: "bot_j", endUserId: devA, xp: 40, level: 1, affection: 3, streakDays: 2, lastActiveDate: "2026-10-10" });
  await db.insert(schema.creditLedger).values({ id: "cred_a", endUserId: devA, delta: 3, reason: "admin", refId: "test:a" });
  await db.insert(schema.mediaAssets).values({ id: "med_a", botId: "bot_j", kind: "chat_photo", prompt: {}, promptText: "x", endUserId: devA, status: "succeeded" } as never);

  console.log("anon login wall");
  const wall = [];
  for (let i = 0; i < 4; i++) wall.push(await fan.consumeAnonMessage(devA));
  assert(wall.join() === "true,true,true,false", "FAN_ANON_MESSAGE_LIMIT=3 → 4th anonymous message blocked");
  assert((await fan.anonMessagesLeft(devA)) === 0, "anonMessagesLeft reports 0");
  const lr = fan.loginRequired();
  assert(lr.status === 401 && ((await lr.json()) as { error: string }).error === "login_required", "clear 401 login_required error");

  console.log("verify + merge");
  mailbox.length = 0;
  await fan.requestFanLogin({ email: "fan@example.com", host, ip: "2.2.2.2", returnPath: "/b/jessica" });
  const tokA = tokenOf(lastLink());
  assert(!(await fan.verifyFanLogin(tokenOf(link1), { host })).ok, "older link invalidated by a newer one");
  const v = await fan.verifyFanLogin(tokA, { host });
  assert(v.ok && v.created && v.returnPath === "/b/jessica", "valid link signs in and returns to chat");
  assert(browserA.get("sb_fan")?.value, "fan session cookie set");
  assert(!(await fan.verifyFanLogin(tokA, { host })).ok, "link is single-use");
  const ctx = await fan.getFanContext();
  assert(ctx.loggedIn && ctx.email === "fan@example.com" && ctx.endUserId !== devA, "signed in → resolves to account primary id");
  assert(await fan.isFanLoggedIn(), "isFanLoggedIn true");
  const primary = ctx.endUserId!;
  const [sess] = await db.select().from(schema.fanSessions);
  assert(sess.id !== browserA.get("sb_fan")!.value, "session stored hashed");
  assert(await isAttested(primary), "18+ attestation carried to the account");
  const convP = await getOrCreateConversation("bot_j", primary);
  assert((await getHistory(convP.id)).map((m) => m.content).join("|") === "hi from device A|hey A", "conversation + messages moved");
  assert((await db.select().from(schema.memories).where(eq(schema.memories.endUserId, primary))).length === 1, "memories moved");
  const [rel] = await db.select().from(schema.relationshipState).where(eq(schema.relationshipState.endUserId, primary));
  assert(rel?.xp === 40 && rel.streakDays === 2, "relationship state moved");
  const [med] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, "med_a"));
  assert(med.endUserId === primary, "media unlock ownership moved");

  console.log("welcome credits");
  await credits.ensureWelcomeGrant(primary);
  await credits.ensureWelcomeGrant(primary);
  assert((await credits.getBalance(primary)) === 3 + 5, "verified account gets WELCOME_CREDITS once (+ merged ledger)");

  console.log("second device with its own data");
  const devB = "usr_devb1";
  const browserB = new Browser(devB);
  asBrowser(browserB);
  await recordAttestation(devB);
  const convB = await getOrCreateConversation("bot_j", devB);
  await appendMessage(convB.id, { role: "user", content: "hi from device B" });
  const convB2 = await getOrCreateConversation("bot_other", devB);
  await appendMessage(convB2.id, { role: "user", content: "other bot" });
  await db.insert(schema.relationshipState).values({ botId: "bot_j", endUserId: devB, xp: 10, level: 1, affection: 9, streakDays: 0 });
  await db.insert(schema.creditLedger).values({ id: "cred_b", endUserId: devB, delta: 2, reason: "admin", refId: "test:b" });
  mailbox.length = 0;
  await fan.requestFanLogin({ email: "FAN@example.com", host, ip: "3.3.3.3" });
  const vb = await fan.verifyFanLogin(tokenOf(lastLink()), { host });
  assert(vb.ok && !vb.created, "same email on device B logs into the same account");
  const hist = (await getHistory(convP.id)).map((m) => m.content);
  assert(hist.length === 3 && hist.includes("hi from device B") && hist.includes("hi from device A"), "same-bot threads combined, nothing lost");
  const otherConv = await db.select().from(schema.conversations).where(eq(schema.conversations.endUserId, primary));
  assert(otherConv.length === 2, "other-bot conversation moved too");
  const [rel2] = await db.select().from(schema.relationshipState).where(eq(schema.relationshipState.endUserId, primary));
  assert(rel2.xp === 40 && rel2.affection === 9, "relationship merge keeps the best of both");
  await credits.ensureWelcomeGrant(primary);
  assert((await credits.getBalance(primary)) === 3 + 5 + 2, "device B credits merged; no second welcome grant");
  const before = (await db.execute(sql`select count(*)::int as n from messages`)) as unknown;
  await fan.mergeEndUserIntoAccount(devB, vb.ok ? vb.accountId : "");
  await fan.mergeEndUserIntoAccount(devA, vb.ok ? vb.accountId : "");
  const after = (await db.execute(sql`select count(*)::int as n from messages`)) as unknown;
  assert(JSON.stringify(before) === JSON.stringify(after) && (await getHistory(convP.id)).length === 3, "re-running merge is idempotent");
  const [devBRow] = await db.select().from(schema.endUsers).where(eq(schema.endUsers.id, devB));
  assert(devBRow.accountId === (vb.ok ? vb.accountId : ""), "device linked to account");

  console.log("token expiry");
  mailbox.length = 0;
  await fan.requestFanLogin({ email: "late@example.com", host, ip: "4.4.4.4" });
  const lateTok = tokenOf(lastLink());
  await db.update(schema.fanLoginTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.fanLoginTokens.email, "late@example.com"));
  asBrowser(new Browser("usr_late1"));
  assert(!(await fan.verifyFanLogin(lateTok, { host })).ok, "expired link rejected");
  assert(!(await fan.verifyFanLogin("garbage", { host })).ok, "unknown token rejected");

  console.log("logout");
  asBrowser(browserB);
  await fan.logoutFan();
  const out = await fan.getFanContext();
  assert(!out.loggedIn && out.endUserId === devB, "after logout the device is anonymous again");
  assert((await db.select().from(schema.conversations).where(eq(schema.conversations.endUserId, devB))).length === 0, "device id holds no account data after logout");
  assert((await credits.getBalance(devB)) === 0, "signed-out device can't spend account credits");

  console.log("deletion");
  asBrowser(browserA);
  const acct = (await fan.getFanContext()) as { accountId: string; loggedIn: true };
  await fan.deleteFanAccount(acct.accountId);
  assert(!(await fan.getFanContext()).loggedIn, "sessions revoked");
  assert((await db.select().from(schema.messages)).filter((m) => m.content.includes("device")).length === 0, "messages deleted");
  assert((await db.select().from(schema.conversations).where(eq(schema.conversations.endUserId, primary))).length === 0, "conversations deleted");
  assert((await db.select().from(schema.memories).where(eq(schema.memories.endUserId, primary))).length === 0, "memories deleted");
  assert((await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, "med_a"))).length === 0, "media records deleted");
  const ledger = await db.select().from(schema.creditLedger).where(eq(schema.creditLedger.endUserId, primary));
  const tomb = await db.select().from(schema.creditLedger).where(eq(schema.creditLedger.endUserId, `deleted_${acct.accountId}`));
  assert(ledger.length === 0 && tomb.length >= 3, "credit ledger anonymized, not attributed to the fan");
  const [gone] = await db.select().from(schema.fanAccounts).where(eq(schema.fanAccounts.id, acct.accountId));
  assert(gone.deletedAt && !gone.email.includes("fan@example.com"), "email removed from account row");
  mailbox.length = 0;
  asBrowser(new Browser("usr_again1"));
  await fan.requestFanLogin({ email: "fan@example.com", host, ip: "5.5.5.5" });
  const again = await fan.verifyFanLogin(tokenOf(lastLink()), { host });
  const ctx2 = await fan.getFanContext();
  await credits.ensureWelcomeGrant(ctx2.endUserId!);
  assert(again.ok && again.created && (await credits.getBalance(ctx2.endUserId!)) === 0, "re-signup after deletion gets no second welcome grant");

  console.log("anon trial is configurable");
  process.env.ANON_TRIAL_CREDITS = "2";
  await credits.ensureWelcomeGrant("usr_trial1");
  await credits.ensureWelcomeGrant("usr_trial1");
  assert((await credits.getBalance("usr_trial1")) === 2, "ANON_TRIAL_CREDITS granted once per device");
  delete process.env.ANON_TRIAL_CREDITS;

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
