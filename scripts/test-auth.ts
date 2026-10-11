// Headless tests for creator/admin auth, sessions, admin bootstrap and IDOR guards.
// Run: npx tsx --conditions=react-server scripts/test-auth.ts
process.env.PGLITE_DIR = "./.data/test-pglite-auth";
process.env.MEDIA_DIR = "./.data/test-media-auth";
process.env.ADMIN_EMAILS = "boss@snowbots.test";
process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
delete process.env.RESEND_API_KEY;
delete process.env.DATABASE_URL;

export {};

type Cookie = { name: string; value: string };
/** A fake browser: the session code reads/writes cookies through globalThis.__sbTestCookies. */
class Browser {
  store = new Map<string, string>();
  get(name: string): Cookie | undefined {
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
const use = (b: Browser) => ((globalThis as { __sbTestCookies?: unknown }).__sbTestCookies = b);

// Capture "sent" emails (no RESEND_API_KEY → the mailer logs them via console.warn).
const mails: { to: string; text: string }[] = [];
const origWarn = console.warn;
console.warn = (...a: unknown[]) => {
  const s = a.map(String).join(" ");
  const m = s.match(/^\[email\] .*?To: (\S+) \|/);
  if (m) mails.push({ to: m[1], text: s });
  else origWarn(...a);
};
const lastLink = (to: string, pathPart: string) => {
  const mail = [...mails].reverse().find((x) => x.to === to && x.text.includes(pathPart));
  const m = mail?.text.match(/token=([\w-]+)/);
  return m?.[1] ?? "";
};

async function main() {
  const crypto = await import("@/lib/auth/crypto");
  const acc = await import("@/lib/auth/accounts");
  const session = await import("@/lib/auth/session");
  const guards = await import("@/lib/auth/guards");
  const { safeNext } = await import("@/lib/auth/redirect");
  const { signImport } = await import("@/lib/admin/import-sig");
  const { createBot, listBots } = await import("@/lib/services/bots");
  const { getDb, schema } = await import("@/lib/db");
  const { newId } = await import("@/lib/ids");
  const { eq } = await import("drizzle-orm");

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };
  const rejects = async (p: Promise<unknown>, msg: string) => {
    let threw = false;
    try {
      await p;
    } catch {
      threw = true;
    }
    assert(threw, msg);
  };

  console.log("password hashing");
  const h = await crypto.hashPassword("correct horse battery");
  assert(h.startsWith("scrypt$") && !h.includes("correct"), "scrypt hash format, no plaintext");
  assert(await crypto.verifyPassword("correct horse battery", h), "right password verifies");
  assert(!(await crypto.verifyPassword("wrong horse battery", h)), "wrong password fails");
  assert(!(await crypto.verifyPassword("anything", null)), "missing hash fails (no throw)");
  assert(crypto.passwordProblem("short") !== null, "short passwords rejected");
  assert(h !== (await crypto.hashPassword("correct horse battery")), "salted (same password → different hash)");

  console.log("open-redirect guard");
  assert(safeNext("/dashboard/bots/x") === "/dashboard/bots/x", "relative path allowed");
  for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "/\nx", ""]) {
    assert(safeNext(bad) === "/dashboard", `blocked: ${JSON.stringify(bad)}`);
  }

  console.log("first-admin bootstrap (/setup)");
  const admin = new Browser();
  use(admin);
  assert(!(await acc.adminExists()), "no admin on a fresh install");
  const mailsBefore = mails.length;
  const r0 = await acc.requestAdminSetup("intruder@evil.test");
  assert(r0.ok && mails.length === mailsBefore, "non-allowlisted email: generic answer, no email sent");
  const r1 = await acc.requestAdminSetup("BOSS@snowbots.test");
  assert(r1.ok, "allowlisted email (case-insensitive) gets a setup link");
  const setupToken = lastLink("boss@snowbots.test", "/setup/complete");
  assert(setupToken.length > 20, "setup link contains a token");
  assert(!(await acc.completeAdminSetup("bogus-token", "a-very-strong-pass")).ok, "bogus setup token rejected");
  assert((await acc.completeAdminSetup(setupToken, "a-very-strong-pass")).ok, "setup completes with the emailed token");
  assert(!(await acc.completeAdminSetup(setupToken, "a-very-strong-pass")).ok, "setup token is single-use");
  const me = await session.getCurrentUser();
  assert(me?.role === "admin" && me.emailVerified, "admin is signed in, verified");
  assert(!(await acc.requestAdminSetup("boss@snowbots.test")).ok, "/setup is closed once an admin exists");

  console.log("creator sign-up / verify / login");
  const alice = new Browser();
  use(alice);
  assert((await acc.signUp({ email: "Alice@Example.test", password: "alice-password-1", name: "Alice" })).ok, "sign-up works");
  let a = await session.getCurrentUser();
  assert(a?.email === "alice@example.test" && a.role === "creator" && !a.emailVerified, "signed in as unverified creator, email lower-cased");
  assert(!(await acc.signUp({ email: "alice@example.test", password: "another-password", name: "x" })).ok, "duplicate sign-up refused (no takeover)");
  const vTok = lastLink("alice@example.test", "/verify-email");
  assert((await acc.verifyEmailToken(vTok)).ok, "verification link works");
  assert(!(await acc.verifyEmailToken(vTok)).ok, "verification link is single-use");
  a = await session.getCurrentUser();
  assert(a?.emailVerified && a.role === "creator", "now verified, still a creator");
  assert(!(await acc.logIn({ email: "alice@example.test", password: "wrong-password-x" })).ok, "wrong password refused");
  const alice2 = new Browser();
  use(alice2);
  assert((await acc.logIn({ email: "ALICE@example.test", password: "alice-password-1" })).ok, "login works (case-insensitive email)");

  console.log("admin promotion only via a verified inbox");
  const db = await getDb();
  await db.update(schema.users).set({ role: "creator" }).where(eq(schema.users.email, "boss@snowbots.test"));
  process.env.ADMIN_EMAILS = "boss@snowbots.test,second@snowbots.test";
  const second = new Browser();
  use(second);
  await acc.signUp({ email: "second@snowbots.test", password: "second-password", name: "S" });
  assert((await session.getCurrentUser())?.role === "creator", "allowlisted sign-up is NOT admin before verifying");
  await acc.verifyEmailToken(lastLink("second@snowbots.test", "/verify-email"));
  assert((await session.getCurrentUser())?.role === "admin", "becomes admin after confirming the inbox");
  await db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.email, "boss@snowbots.test"));

  console.log("password reset");
  use(alice);
  assert(await session.getCurrentUser(), "alice's first device is signed in");
  const nobodyBefore = mails.length;
  const rNo = await acc.requestPasswordReset("nobody@example.test");
  assert(rNo.ok && mails.length === nobodyBefore, "unknown email: same generic answer, nothing sent");
  await acc.requestPasswordReset("alice@example.test");
  const rTok = lastLink("alice@example.test", "/reset-password");
  const resetter = new Browser();
  use(resetter);
  assert((await acc.resetPassword(rTok, "alice-new-password")).ok, "reset with emailed token");
  assert(!(await acc.resetPassword(rTok, "alice-newer-password")).ok, "reset token is single-use");
  assert((await session.getCurrentUser())?.email === "alice@example.test", "resetting device is signed in");
  use(alice);
  assert(!(await session.getCurrentUser()), "old sessions revoked by the reset");
  assert((await acc.logIn({ email: "alice@example.test", password: "alice-new-password" })).ok, "new password works");

  console.log("bot ownership + IDOR guards");
  const bob = new Browser();
  use(bob);
  await acc.signUp({ email: "bob@example.test", password: "bob-password-1", name: "Bob" });
  const bobUser = (await session.getCurrentUser())!;
  use(alice);
  const aliceUser = (await session.getCurrentUser())!;
  const persona = { personality: "p", backstory: "", speakingStyle: "", greeting: "hi", exampleDialogue: "", boundaries: "" };
  const aliceBot = await createBot({ name: "Alice Bot", tagline: "", persona, theme: { primary: "#38bdf8", background: "#0b1220" }, ownerId: aliceUser.id });
  const bobBot = await createBot({ name: "Bob Bot", tagline: "", persona, theme: { primary: "#38bdf8", background: "#0b1220" }, ownerId: bobUser.id });
  const legacyBot = await createBot({ name: "Legacy", tagline: "", persona, theme: { primary: "#38bdf8", background: "#0b1220" } });
  const aliceAsset = newId("img");
  await db.insert(schema.mediaAssets).values({ id: aliceAsset, botId: aliceBot, kind: "chat_photo", prompt: { identity: "", shot: "", scene: "", camera: "", lighting: "", style: "" }, promptText: "x" });

  assert((await listBots({ ownerId: aliceUser.id })).map((b) => b.id).join() === aliceBot, "creator's list only has their bot");
  assert(await guards.assertBotScope(aliceBot, { asset: aliceAsset }), "owner passes bot + child scope");
  use(bob);
  await rejects(session.assertBotAccess(aliceBot), "other creator can't touch the bot");
  await rejects(session.assertBotAccess(legacyBot), "creators can't touch unowned legacy bots");
  await rejects(guards.assertBotScope(bobBot, { asset: aliceAsset }), "IDOR blocked: own botId + someone else's assetId");
  await rejects(guards.assertBotScope(bobBot, { sheet: "sheet_does_not_exist" }), "unknown child id rejected");
  const g = await guards.guardState(aliceBot);
  assert(g.error && !g.user, "guardState returns { error } instead of throwing");
  use(new Browser());
  await rejects(session.assertBotAccess(bobBot), "signed-out requests rejected");
  await rejects(session.assertAdmin(), "signed-out isn't admin");
  use(admin);
  assert(await session.assertBotAccess(legacyBot), "admin can manage legacy bots");
  assert(await guards.assertBotScope(aliceBot, { asset: aliceAsset }), "admin can manage any creator's bot");

  console.log("admin user management");
  const adminUser = (await session.getCurrentUser())!;
  assert(!(await acc.adminSetRole(adminUser.id, adminUser.id, "creator")).ok, "admin can't demote themself");
  assert(!(await acc.adminSetStatus(adminUser.id, adminUser.id, "disabled")).ok, "admin can't disable themself");
  assert(!(await acc.adminDeleteUser(adminUser.id, bobUser.id)).ok, "can't delete a user who still owns bots");
  assert((await acc.adminSetStatus(adminUser.id, bobUser.id, "disabled")).ok, "disable bob");
  use(bob);
  assert(!(await session.getCurrentUser()), "disabled user's session no longer resolves");
  assert(!(await acc.logIn({ email: "bob@example.test", password: "bob-password-1" })).ok, "disabled user can't log in");
  use(admin);
  await acc.adminSetStatus(adminUser.id, bobUser.id, "active");
  assert((await acc.adminCreateUser(adminUser.id, { email: "carol@example.test", name: "Carol", role: "creator" })).ok, "invite a user");
  const inviteTok = lastLink("carol@example.test", "/reset-password");
  const carol = new Browser();
  use(carol);
  assert((await acc.resetPassword(inviteTok, "carol-password-1")).ok, "invitee sets a password via the invite link");
  assert((await session.getCurrentUser())?.emailVerified, "invite link also confirms the email");
  use(admin);
  const [carolRow] = await db.select().from(schema.users).where(eq(schema.users.email, "carol@example.test"));
  assert((await acc.adminDeleteUser(adminUser.id, carolRow.id)).ok, "delete a user with no bots");
  const audits = await db.select().from(schema.auditLog);
  assert(audits.some((x) => x.action === "admin.user_deleted") && audits.some((x) => x.action === "admin.setup_completed"), "admin actions are audited");

  console.log("logout");
  await session.endSession();
  assert(!(await session.getCurrentUser()), "logout ends the session");

  console.log("build-artifact import signature");
  const s1 = signImport("x".repeat(32), "1", "m", new Uint8Array([1, 2]));
  assert(s1 === signImport("x".repeat(32), "1", "m", new Uint8Array([1, 2])), "deterministic");
  assert(s1 !== signImport("x".repeat(32), "1", "m", new Uint8Array([1, 3])), "body is covered by the signature");
  assert(s1 !== signImport("x".repeat(32), "1", "n", new Uint8Array([1, 2])), "meta is covered by the signature");

  console.log("\nAll auth tests passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
