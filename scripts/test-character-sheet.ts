// Headless E2E for the character-sheet pipeline (mock providers).
// Run: npx tsx --conditions=react-server scripts/test-character-sheet.ts
process.env.PGLITE_DIR = "./.data/test-pglite";
process.env.MEDIA_DIR = "./.data/test-media";

async function main() {
  const { createBot } = await import("@/lib/services/bots");
  const sheet = await import("@/lib/media/character-sheet");
  const { getBotById } = await import("@/lib/services/bots");
  const { imagePromptViolation } = await import("@/lib/safety/moderation");
  const { runAssets } = await import("@/lib/media/jobs");
  const { onAssetSettled } = await import("@/lib/media/settle");
  const processSheetJobs = (ids: string[]) => runAssets(ids, onAssetSettled);

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };

  console.log("safety");
  assert(imagePromptViolation("a teenage girl in school uniform") !== null, "youthful descriptors blocked");
  assert(imagePromptViolation("adult woman, 28, freckles, red hair") === null, "adult descriptor allowed");

  const botId = await createBot({
    name: "Test Jax",
    tagline: "test",
    persona: {
      personality: "Sarcastic snowboard coach",
      backstory: "Lives in Whistler",
      speakingStyle: "Short",
      greeting: "Yo",
      exampleDialogue: "",
      boundaries: "",
    },
  });

  console.log("rejects unsafe look notes");
  let threw = false;
  try {
    await sheet.startSheet(botId, "a 16 year old boy");
  } catch {
    threw = true;
  }
  assert(threw, "minor look description rejected");

  console.log("anchoring");
  const { sheetId, assetIds } = await sheet.startSheet(botId, "late 20s man, short black hair, stubble, athletic");
  assert(assetIds.length === 4, "4 anchor candidates queued");
  await processSheetJobs(assetIds);
  let [s] = (await sheet.listSheets(botId)).filter((x) => x.id === sheetId);
  assert(s.status === "awaiting_anchor", `status awaiting_anchor (got ${s.status})`);
  assert(s.assets.every((a) => a.status === "succeeded" && a.url), "all candidates stored with URLs");

  console.log("expanding");
  const anchor = s.assets[0];
  const refIds = await sheet.chooseAnchor(sheetId, anchor.id);
  assert(refIds.length === 7, "7 angle/expression refs queued");
  await processSheetJobs(refIds);
  [s] = (await sheet.listSheets(botId)).filter((x) => x.id === sheetId);
  assert(s.status === "ready", `status ready (got ${s.status})`);
  const refs = s.assets.filter((a) => a.kind === "sheet_ref");
  assert(refs.length === 8 && refs.every((r) => r.approved), "8 approved refs incl. anchor");
  assert(
    refs.filter((r) => r.id !== anchor.id).every((r) => r.referenceIds.includes(anchor.id) && r.promptText.includes("same person")),
    "refs conditioned on anchor",
  );

  console.log("regenerate + activate");
  await sheet.regenerateAsset(refs[1].id);
  await sheet.reopenSheetForRegeneration(sheetId);
  await processSheetJobs([refs[1].id]);
  [s] = (await sheet.listSheets(botId)).filter((x) => x.id === sheetId);
  assert(s.status === "ready", "sheet settles back to ready after re-roll");
  await sheet.activateSheet(sheetId);
  const bot = await getBotById(botId);
  assert(bot?.avatarUrl?.startsWith("/api/media/bots/"), `avatar set (${bot?.avatarUrl})`);

  const picked = await sheet.getReferenceSet(botId, ["smile"], 4);
  assert(picked[0] === anchor.id && picked.length === 4, "reference set starts with anchor");

  console.log("\nALL PASSED");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
