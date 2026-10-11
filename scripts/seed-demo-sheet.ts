// Dev helper: builds + activates a (mock) character sheet for the demo bot in the dev DB.
// Run with the dev server STOPPED (PGlite is single-process):
//   npx tsx --conditions=react-server scripts/seed-demo-sheet.ts
async function main() {
  const { getBotBySlug } = await import("@/lib/services/bots");
  const sheet = await import("@/lib/media/character-sheet");
  const { runAssets } = await import("@/lib/media/jobs");
  const { onAssetSettled } = await import("@/lib/media/settle");
  const run = (ids: string[]) => runAssets(ids, onAssetSettled);

  const bot = await getBotBySlug(process.argv[2] ?? "aurora");
  if (!bot) throw new Error("bot not found");
  const { sheetId, assetIds } = await sheet.startSheet(bot.id, undefined);
  await run(assetIds);
  const [s] = (await sheet.listSheets(bot.id)).filter((x) => x.id === sheetId);
  await run(await sheet.chooseAnchor(sheetId, s.assets[0].id));
  await sheet.activateSheet(sheetId);
  console.log(`Activated sheet ${sheetId} for ${bot.name}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
