// Headless tests for credits + chat photos (mock providers).
// Run: npx tsx --conditions=react-server scripts/test-chat-photo.ts
process.env.PGLITE_DIR = "./.data/test-pglite-photo";
process.env.MEDIA_DIR = "./.data/test-media-photo";
process.env.WELCOME_CREDITS = "12";
// These suites exercise credits on anonymous ids; give them the same trial so the ledger math is unchanged.
process.env.ANON_TRIAL_CREDITS = "12";
process.env.PHOTO_COST_STANDARD = "5";

async function main() {
  const { createBot, getBotById } = await import("@/lib/services/bots");
  const sheet = await import("@/lib/media/character-sheet");
  const { runAssets } = await import("@/lib/media/jobs");
  const { onAssetSettled } = await import("@/lib/media/settle");
  const credits = await import("@/lib/services/credits");
  const { requestChatPhoto, getPhotoForUser } = await import("@/lib/media/chat-photo");
  const { getDb, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };
  const settle = (ids: string[]) => runAssets(ids, onAssetSettled);
  const waitFor = async (fn: () => Promise<boolean>, ms = 5000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await fn()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };

  console.log("credits ledger");
  const u = `user_${Date.now()}`;
  await credits.ensureWelcomeGrant(u);
  await credits.ensureWelcomeGrant(u);
  assert((await credits.getBalance(u)) === 12, "welcome grant is idempotent (12)");
  const results = await Promise.all([1, 2, 3].map((i) => credits.debit(u, "bot_x", 5, `ref_${u}_${i}`)));
  assert(results.filter((r) => r.ok).length === 2, "concurrent debits never overdraw (2 of 3 succeed)");
  assert((await credits.getBalance(u)) === 2, "balance 2 after two debits");
  const dup = await credits.debit(u, "bot_x", 1, `ref_${u}_1`);
  assert(dup.ok && (await credits.getBalance(u)) === 2, "duplicate refId debit is a no-op");
  await credits.refund(`ref_${u}_1`);
  await credits.refund(`ref_${u}_1`);
  assert((await credits.getBalance(u)) === 7, "refund is idempotent (balance 7)");

  console.log("chat photo requires a character sheet");
  const botId = await createBot({
    name: "Photo Test",
    tagline: "t",
    persona: { personality: "Cheerful ski instructor", backstory: "Aspen", speakingStyle: "Upbeat", greeting: "Hi", exampleDialogue: "", boundaries: "" },
  });
  let bot = (await getBotById(botId))!;
  const user = `user_b_${Date.now()}`;
  const args = { scene: "snowy mountain summit at sunrise", framing: "selfie" as const };
  const none = await requestChatPhoto({ bot, endUserId: user, args });
  assert(!none.ok && none.reason === "no_character_sheet", "rejected without active sheet");

  const { sheetId, assetIds } = await sheet.startSheet(botId, "early 30s woman, long auburn hair, green eyes");
  await settle(assetIds);
  const [s1] = await sheet.listSheets(botId);
  await settle(await sheet.chooseAnchor(sheetId, s1.assets[0].id));
  await sheet.activateSheet(sheetId);
  bot = (await getBotById(botId))!;

  console.log("chat photo happy path");
  const ok = await requestChatPhoto({ bot, endUserId: user, args });
  assert(ok.ok, "photo request accepted");
  if (!ok.ok) return;
  assert(ok.balance === 7, `debited 5 from welcome 12 (balance ${ok.balance})`);
  const done = await waitFor(async () => (await getPhotoForUser(ok.photoId, user))?.status === "succeeded");
  assert(done, "photo job succeeded (detached runner)");
  const view = await getPhotoForUser(ok.photoId, user);
  assert(view?.url === `/api/photos/${ok.photoId}/image` && !view.locked, `owner-checked photo URL (${view?.url})`);
  assert((await getPhotoForUser(ok.photoId, "someone_else")) === null, "other users cannot see the photo");
  const db = await getDb();
  const [row] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, ok.photoId));
  assert(row.referenceIds.length === 4 && row.promptText.includes("same person"), "identity-locked with 4 sheet refs");
  assert(row.route === "chat_standard" && row.promptText.includes("snowy mountain"), "standard route + scene composed");

  console.log("guards");
  const bad = await requestChatPhoto({ bot, endUserId: user, args: { scene: "a school classroom with a teenage girl", framing: "portrait" } });
  assert(!bad.ok && bad.reason === "not_allowed", "youthful scene blocked before charging");
  assert((await credits.getBalance(user)) === 7, "blocked request not charged");
  const second = await requestChatPhoto({ bot, endUserId: user, args });
  assert(second.ok, "second photo ok (balance 2)");
  const broke = await requestChatPhoto({ bot, endUserId: user, args });
  assert(!broke.ok && broke.reason === "insufficient_credits", "insufficient credits rejected");

  console.log("failed jobs refund");
  if (second.ok) {
    await waitFor(async () => (await getPhotoForUser(second.photoId, user))?.status === "succeeded");
    await db.update(schema.mediaAssets).set({ status: "failed" }).where(eq(schema.mediaAssets.id, second.photoId));
    const [failed] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, second.photoId));
    await onAssetSettled(failed);
    await onAssetSettled(failed);
    assert((await credits.getBalance(user)) === 7, "failed photo refunded exactly once");
  }

  console.log("\nALL PASSED");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
