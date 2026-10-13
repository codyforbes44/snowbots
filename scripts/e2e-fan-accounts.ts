// HTTP e2e for fan accounts against a running server started with a mock email outbox, e.g.:
//   EMAIL_DEV_OUTBOX=/tmp/outbox.jsonl FAN_ANON_MESSAGE_LIMIT=2 npm run start
//   BASE_URL=http://localhost:3000 EMAIL_DEV_OUTBOX=/tmp/outbox.jsonl npm run e2e:fan -- [slug]
import fs from "node:fs";
export {};
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUTBOX = process.env.EMAIL_DEV_OUTBOX ?? "/tmp/outbox.jsonl";
const LIMIT = Number(process.env.FAN_ANON_MESSAGE_LIMIT ?? 2);
const slug = process.argv[2] ?? "aurora";
let failed = 0;
const assert = (c: unknown, m: string) => (c ? console.log(`  ✓ ${m}`) : (failed++, console.error(`  ✗ ${m}`)));

const jar = new Map<string, string>();
const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
const keep = (r: Response) => {
  for (const s of r.headers.getSetCookie?.() ?? []) {
    const [kv, ...attrs] = s.split(";");
    const [k, v] = kv.split("=");
    if (!v || attrs.some((a) => /expires=thu, 01 jan 1970/i.test(a.trim()) || /max-age=0/i.test(a.trim()))) jar.delete(k.trim());
    else jar.set(k.trim(), v);
  }
  return r;
};
const get = (p: string) => fetch(BASE + p, { headers: { cookie: cookie() }, redirect: "manual" }).then(keep);
const post = (p: string, body: BodyInit, type: string) =>
  fetch(BASE + p, { method: "POST", headers: { cookie: cookie(), "content-type": type, origin: BASE }, body, redirect: "manual" }).then(keep);
const form = (o: Record<string, string>) => new URLSearchParams(o);
const FORM = "application/x-www-form-urlencoded";
const lastToken = (to: string) => {
  const lines = fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, "utf8").trim().split("\n") : [];
  const mail = lines.map((l) => JSON.parse(l) as { to: string; text: string }).filter((m) => m.to === to).at(-1);
  const url = mail?.text.match(/https?:\/\/\S+/)?.[0];
  return url ? { url, token: decodeURIComponent(new URL(url).searchParams.get("token") ?? "") } : null;
};
const login = async (email: string, returnPath = "/account") => {
  const r = await post("/api/fan/login", JSON.stringify({ email, returnPath }), "application/json");
  const t = lastToken(email);
  return { r, t };
};

async function main() {
  const email = `e2e+${Date.now()}@example.com`;
  await get(`/b/${slug}`);
  const attest = await post("/api/attest", form({ decision: "yes", terms: "on", returnPath: `/b/${slug}` }), FORM);
  assert(attest.status === 303, "fan confirms 18+");
  const page = await get(`/b/${slug}`);
  const html = await page.text();
  const botId = html.match(/bot_[a-z0-9_]+/)?.[0];
  assert(page.status === 200 && html.includes('href="/account"'), "chat shows a sign-in entry point");

  console.log("anonymous limit");
  const codes: number[] = [];
  for (let i = 0; i <= LIMIT; i++) {
    const c = await post("/api/chat", JSON.stringify({ botId, message: `hello ${i}` }), "application/json");
    await c.text();
    codes.push(c.status);
  }
  assert(codes.slice(0, LIMIT).every((c) => c === 200) && codes[LIMIT] === 401, `first ${LIMIT} messages free, then 401 (${codes.join(",")})`);
  const unlockAnon = await post("/api/photos/nope/unlock", "", "application/json");
  assert(unlockAnon.status === 401 && (await unlockAnon.text()).includes("login_required"), "photo unlock requires sign-in");
  const st = (await (await get(`/api/bots/${botId}/state`)).json()) as { loggedIn: boolean; anonLeft: number; balance: number };
  assert(st.loggedIn === false && st.anonLeft === 0 && st.balance === 0, "state: signed out, 0 messages left, 0 anon credits");

  console.log("magic link");
  const unknown = await post("/api/fan/login", JSON.stringify({ email: `nobody+${Date.now()}@example.com` }), "application/json");
  const { r, t } = await login(email, `/b/${slug}`);
  const [a, b] = [await unknown.json(), await r.json()];
  assert(r.status === 200 && JSON.stringify(a) === JSON.stringify(b), "identical response for any email");
  const evil = await fetch(BASE + "/api/fan/login", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.com" }, body: "{}" });
  assert(evil.status === 403, "cross-origin login request rejected");
  assert(t && t.url.startsWith(`${BASE}/account/confirm?token=`), "link points at this host's confirm page");
  const confirm = await get(`/account/confirm?token=${encodeURIComponent(t!.token)}`);
  assert(confirm.status === 200 && (await confirm.text()).includes("/api/fan/verify"), "confirm page needs a click (GET doesn't consume)");
  const v = await post("/api/fan/verify", form({ token: t!.token }), FORM);
  assert(v.status === 303 && v.headers.get("location") === `/b/${slug}` && jar.has("sb_fan"), "verify signs in and returns to chat");
  const reuse = await post("/api/fan/verify", form({ token: t!.token }), FORM);
  assert(reuse.headers.get("location") === "/account?error=link", "link can't be reused");

  console.log("signed in");
  const chat = await post("/api/chat", JSON.stringify({ botId, message: "back again" }), "application/json");
  await chat.text();
  assert(chat.status === 200, "signed-in fan can keep chatting");
  const acct = await (await get("/account")).text();
  assert(acct.includes(email) && /💎 <!-- -->5|💎 5/.test(acct), "/account shows email and 5 welcome credits");
  const page2 = await (await get(`/b/${slug}`)).text();
  assert(page2.includes("hello 0"), "anonymous history kept after sign-in");
  const unlock = await post("/api/photos/nope/unlock", "", "application/json");
  assert(unlock.status === 404, "unlock passes the login gate when signed in");

  console.log("logout + delete");
  const out = await post("/api/fan/logout", "", FORM);
  assert(out.status === 303 && !jar.has("sb_fan"), "logout clears the fan session");
  const st2 = (await (await get(`/api/bots/${botId}/state`)).json()) as { loggedIn: boolean };
  assert(st2.loggedIn === false, "signed out after logout");
  const again = await login(email);
  await post("/api/fan/verify", form({ token: again.t!.token }), FORM);
  const badDel = await post("/api/fan/delete", form({ confirm: "nope" }), FORM);
  assert(badDel.headers.get("location") === "/account?error=confirm", "delete needs typed confirmation");
  const del = await post("/api/fan/delete", form({ confirm: "DELETE" }), FORM);
  assert(del.headers.get("location") === "/account?deleted=1" && !jar.has("sb_fan"), "account deleted and signed out");
  const third = await login(email);
  await post("/api/fan/verify", form({ token: third.t!.token }), FORM);
  const acct3 = await (await get("/account")).text();
  assert(acct3.includes(email) && /💎 <!-- -->0|💎 0/.test(acct3), "fresh account after deletion: data gone, no second welcome grant");

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
