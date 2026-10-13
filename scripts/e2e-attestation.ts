// HTTP e2e for the 18+ gate against a running server. Run: BASE_URL=http://localhost:3000 npx tsx scripts/e2e-attestation.ts [slug]
export {};
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const slug = process.argv[2] ?? "aurora";
let failed = 0;
const assert = (c: unknown, m: string) => (c ? console.log(`  ✓ ${m}`) : (failed++, console.error(`  ✗ ${m}`)));
let cookie = "";
const keep = (r: Response) => {
  const c = r.headers.getSetCookie?.() ?? [];
  for (const s of c) cookie = s.split(";")[0];
  return r;
};
const get = (p: string) => fetch(BASE + p, { headers: { cookie }, redirect: "manual" }).then(keep);
const post = (p: string, body: BodyInit, type: string) =>
  fetch(BASE + p, { method: "POST", headers: { cookie, "content-type": type, origin: BASE }, body, redirect: "manual" }).then(keep);

async function main() {
  const page = await get(`/b/${slug}`);
  const html = await page.text();
  assert(page.status === 200 && /Before you chat with/.test(html) && html.includes('href="/terms"'), "first visit shows the 18+ modal with a /terms link");
  const unlock = await post("/api/photos/nope/unlock", "", "application/json");
  assert(unlock.status === 403, "photo unlock rejects unconfirmed fan (403)");

  const no = await post("/api/attest", new URLSearchParams({ decision: "no", returnPath: `/b/${slug}` }), "application/x-www-form-urlencoded");
  assert(no.status === 200 && /only for adults/.test(await no.text()), "'No' shows a polite exit");
  const evil = await post("/api/attest", new URLSearchParams({ decision: "yes", terms: "on", returnPath: "//evil.com" }), "application/x-www-form-urlencoded");
  assert(evil.status === 303 && !String(evil.headers.get("location")).includes("evil.com"), "open redirect blocked");
  const page2 = await get(`/b/${slug}`);
  const html2 = await page2.text();
  assert(page2.status === 200 && !/Before you chat with/.test(html2), "after 'Yes' the chat renders");
  const botId = html2.match(/bot_[a-z0-9_]+/)?.[0];
  const confirmed = cookie;
  cookie = "";
  await get(`/b/${slug}`); // fresh, unconfirmed fan
  const chat = await post("/api/chat", JSON.stringify({ botId, message: "hi" }), "application/json");
  assert(chat.status === 403 && (await chat.text()).includes("age_attestation_required"), "/api/chat rejects unconfirmed fan (403)");
  cookie = confirmed;
  const chat2 = await post("/api/chat", JSON.stringify({ botId, message: "hi" }), "application/json");
  assert(chat2.status === 200, "/api/chat accepts the confirmed fan");

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
