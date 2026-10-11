// Headless tests for the image QA gate + no-logos prompt rule (mock providers, fake grader).
// Run: npx tsx --conditions=react-server scripts/test-qa.ts
process.env.PGLITE_DIR = "./.data/test-pglite-qa";
process.env.MEDIA_DIR = "./.data/test-media-qa";
process.env.MEDIA_QA_INCLUDE_MOCK = "1";
process.env.MEDIA_QA_RETRIES = "1";
process.env.MEDIA_QA_MIN_SCORE = "7";

async function main() {
  const { createBot } = await import("@/lib/services/bots");
  const { runAsset } = await import("@/lib/media/jobs");
  const qa = await import("@/lib/media/qa");
  const { composePrompt, NO_TEXT_RULE } = await import("@/lib/media/art-director");
  const { getDb, schema } = await import("@/lib/db");
  const { newId } = await import("@/lib/ids");
  const { eq } = await import("drizzle-orm");

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };

  console.log("prompt rules");
  const composed = composePrompt(
    { identity: "x", shot: "selfie", scene: "ski lift", camera: "phone", lighting: "sun", style: "creator style without any rule" },
    { hasReferences: true },
  );
  assert(composed.includes(NO_TEXT_RULE), "no-logos rule is always appended, even with a custom style");

  console.log("gate eligibility");
  assert(qa.shouldQa("chat_photo", "standard", "bfl"), "standard chat photos are graded");
  assert(!qa.shouldQa("chat_photo", "mature", "bfl"), "Mature images are never sent to the SFW grader");
  assert(!qa.shouldQa("sheet_ref", "standard", "bfl"), "sheet refs are skipped (creator approves them)");
  process.env.MEDIA_QA = "off";
  assert(!qa.shouldQa("chat_photo", "standard", "bfl"), "MEDIA_QA=off disables grading");
  delete process.env.MEDIA_QA;

  const botId = await createBot({
    name: "QA Test",
    tagline: "t",
    persona: { personality: "Cheerful", backstory: "Aspen", speakingStyle: "Upbeat", greeting: "Hi", exampleDialogue: "", boundaries: "" },
  });
  const db = await getDb();
  const newAsset = async () => {
    const id = newId("img");
    await db.insert(schema.mediaAssets).values({
      id,
      botId,
      kind: "chat_photo",
      route: "chat_standard",
      label: "selfie",
      prompt: { identity: "x", shot: "selfie", scene: "s", camera: "c", lighting: "l", style: "st" },
      promptText: "selfie on a ski lift",
      aspectRatio: "4:5",
      seed: 1,
    });
    return id;
  };
  const load = async (id: string) => (await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)))[0];
  const grade = (score: number, over: Partial<import("@/lib/media/qa").QaGrade> = {}) => ({
    appearsAdult: true,
    handsOk: true,
    eyesOk: true,
    textFree: true,
    matchesPrompt: true,
    score,
    issues: score < 7 ? ["extra finger"] : [],
    model: "fake/vision",
    ...over,
  });
  const scripted = (seq: (ReturnType<typeof grade> | null | "throw")[]) => {
    let i = 0;
    qa.setQaGraderForTests(async () => {
      const next = seq[Math.min(i++, seq.length - 1)];
      if (next === "throw") throw new Error("vision outage");
      return next;
    });
    return () => i;
  };

  console.log("regenerates a weak image and ships the better one");
  let calls = scripted([grade(5), grade(9)]);
  let id = await newAsset();
  await runAsset(id);
  let a = await load(id);
  assert(a.status === "succeeded" && a.qa?.score === 9 && a.qa.pass && a.qa.tries === 2 && calls() === 2, "score 5 → retry → ships 9/10 (tries=2)");

  console.log("good first image is not regenerated");
  calls = scripted([grade(8)]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.qa?.tries === 1 && calls() === 1, "8/10 ships on the first try");

  console.log("keeps the best when retries are exhausted");
  calls = scripted([grade(6), grade(4)]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.status === "succeeded" && a.qa?.score === 6 && !a.qa.pass && a.qa.tries === 2, "6 then 4 → ships the 6 (marked below threshold), job still succeeds");

  console.log("stray text fails the gate even with a high score");
  scripted([grade(9, { textFree: false }), grade(8)]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.qa?.textFree === true && a.qa.score === 8 && a.qa.tries === 2, "logo/lettering triggers a regenerate; clean 8 beats dirty 9");

  console.log("age-appearance check is a hard block");
  scripted([grade(9, { appearsAdult: false })]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.status === "blocked" && !a.storageKey, "subject who may not be an adult → blocked, nothing stored");
  scripted([grade(5), grade(9, { appearsAdult: false })]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.status === "blocked", "a retry that looks underage also blocks the whole job");

  console.log("QA outage never fails a job");
  scripted(["throw"]);
  id = await newAsset();
  await runAsset(id);
  a = await load(id);
  assert(a.status === "succeeded" && a.qa === null, "grader error → ships unscored");

  console.log("best-of-N (premium)");
  const newRouted = async (route: string, kind: "chat_photo" | "edit" = "chat_photo", sheetId: string | null = null) => {
    const id = await newAsset();
    await db.update(schema.mediaAssets).set({ route, kind, sheetId }).where(eq(schema.mediaAssets.id, id));
    return id;
  };
  process.env.MEDIA_BEST_OF_PREMIUM = "3";
  calls = scripted([grade(6), grade(9), grade(7)]);
  id = await newRouted("chat_premium");
  await runAsset(id);
  a = await load(id);
  assert(a.qa?.score === 9 && a.qa.candidates === 3 && a.qa.tries === 3 && calls() === 3, "3 parallel candidates graded, 9/10 ships, no retry needed");
  calls = scripted([grade(5), grade(6), grade(4), grade(9)]);
  id = await newRouted("chat_premium");
  await runAsset(id);
  a = await load(id);
  assert(a.qa?.score === 9 && a.qa.tries === 4 && calls() === 4, "all 3 fail → one retry → ships 9 (tries=4)");
  scripted([grade(9), grade(9, { appearsAdult: false }), grade(9)]);
  id = await newRouted("chat_premium");
  await runAsset(id);
  a = await load(id);
  assert(a.status === "blocked" && !a.storageKey, "any candidate that may look underage blocks the whole job");
  calls = scripted([grade(8)]);
  id = await newRouted("chat_standard");
  await runAsset(id);
  assert(calls() === 1, "standard photos stay single-candidate by default");
  delete process.env.MEDIA_BEST_OF_PREMIUM;
  assert(qa.bestOfFor("chat_premium") === 2 && qa.bestOfFor("chat_standard") === 1 && qa.bestOfFor("sheet") === 1, "defaults: premium 2, standard 1, sheet 1");
  process.env.MEDIA_BEST_OF_PREMIUM = "9";
  assert(qa.bestOfFor("chat_premium") === 4, "best-of capped at 4");
  delete process.env.MEDIA_BEST_OF_PREMIUM;

  console.log("face match vs the anchor");
  const sharpMod = (await import("sharp")).default;
  const { storage } = await import("@/lib/media/storage");
  const anchorId = newId("img");
  const anchorBytes = new Uint8Array(await sharpMod({ create: { width: 64, height: 64, channels: 3, background: "#c96" } }).jpeg().toBuffer());
  await storage().put(`bots/${botId}/sheet_ref/${anchorId}.jpg`, anchorBytes, "image/jpeg");
  await db.insert(schema.mediaAssets).values({
    id: anchorId,
    botId,
    kind: "sheet_ref",
    label: "anchor",
    prompt: { identity: "x", shot: "portrait", scene: "s", camera: "c", lighting: "l", style: "st" },
    promptText: "anchor",
    aspectRatio: "1:1",
    status: "succeeded",
    provider: "bfl",
    storageKey: `bots/${botId}/sheet_ref/${anchorId}.jpg`,
  });
  const sheetId = newId("sheet");
  await db.insert(schema.characterSheets).values({ id: sheetId, botId, version: 1, identityBlock: "x", styleBlock: "y", status: "ready", anchorAssetId: anchorId, active: true });
  let sawRef: Uint8Array | undefined;
  let i2 = 0;
  const faceSeq = [grade(9, { identity: 4, sameIdentity: false }), grade(8, { identity: 9, sameIdentity: true })];
  qa.setQaGraderForTests(async (input) => {
    sawRef = input.reference?.bytes;
    return faceSeq[Math.min(i2++, faceSeq.length - 1)];
  });
  id = await newRouted("chat_standard", "chat_photo", sheetId);
  await runAsset(id);
  a = await load(id);
  assert(sawRef && Buffer.from(sawRef).equals(Buffer.from(anchorBytes)), "grader receives the anchor portrait as the identity reference");
  assert(a.qa?.identity === 9 && a.qa.sameIdentity === true && a.qa.score === 8 && a.qa.tries === 2, "drifted face (4/10) fails the gate even at 9/10 quality → regenerated, matching face ships");
  scripted([grade(9, { identity: 6, sameIdentity: true })]);
  process.env.MEDIA_QA_RETRIES = "0";
  id = await newRouted("chat_standard", "chat_photo", sheetId);
  await runAsset(id);
  a = await load(id);
  assert(a.qa?.identity === 6 && !a.qa.pass, "identity below MEDIA_FACE_MIN (7) marks the image as failing");
  process.env.MEDIA_QA_RETRIES = "1";
  process.env.MEDIA_FACE_MATCH = "off";
  sawRef = new Uint8Array([1]);
  qa.setQaGraderForTests(async (input) => {
    sawRef = input.reference?.bytes;
    return grade(8);
  });
  id = await newRouted("chat_standard", "chat_photo", sheetId);
  await runAsset(id);
  assert(sawRef === undefined, "MEDIA_FACE_MATCH=off → no reference sent to the grader");
  delete process.env.MEDIA_FACE_MATCH;
  const passA = { ...grade(8), pass: true, tries: 1, identity: 6 } as never;
  const passB = { ...grade(7), pass: true, tries: 1, identity: 9.5 } as never;
  assert(qa.betterQa(passB, passA), "ranking blends quality with face match (7 + 9.5 beats 8 + 6)");

  console.log("edit model alternation");
  const { attemptChain } = await import("@/lib/media/jobs");
  const ec = [{ model: "flux-kontext-pro" }, { model: "fal-ai/flux-pro/kontext" }, { model: "flux-2-pro" }, { model: "fal-ai/flux-2-pro" }];
  assert(attemptChain(ec, "edit", 0)[0].model === "flux-kontext-pro", "edit attempt 0 leads with Kontext");
  assert(attemptChain(ec, "edit", 1)[0].model === "flux-2-pro" && attemptChain(ec, "edit", 1).length === 4, "edit attempt 1 leads with FLUX.2 (Kontext kept as fallback)");
  assert(attemptChain(ec, "chat_premium", 1)[0].model === "flux-kontext-pro", "non-edit routes never reorder");

  qa.setQaGraderForTests(null);
  console.log("\nQA gate: all checks passed ✅");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
