// Phase C tests: post-processing + provenance (XMP, C2PA), blur-unlock paywall, edits, LoRA training.
// Run: npx tsx --conditions=react-server scripts/test-phase-c.ts
import { execSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

process.env.PGLITE_DIR = "./.data/test-pglite-c";
process.env.MEDIA_DIR = "./.data/test-media-c";
process.env.WELCOME_CREDITS = "30";
// These suites exercise credits on anonymous ids; give them the same trial so the ledger math is unchanged.
process.env.ANON_TRIAL_CREDITS = "30";
process.env.PHOTO_COST_STANDARD = "5";
process.env.LORA_POLL_INTERVAL_MS = "50";

const CERT_DIR = "./.data/test-c2pa-certs";

/** Throwaway CA + ES256 signing cert (C2PA requires a non-CA leaf with digitalSignature + an allowed EKU). */
function makeTestCerts() {
  fs.rmSync(CERT_DIR, { recursive: true, force: true });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const w = (f: string, c: string) => fs.writeFileSync(path.join(CERT_DIR, f), c);
  w("ca.cnf", "[req]\ndistinguished_name=dn\n[dn]\n[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
  w("leaf.ext", "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=emailProtection\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n");
  const run = (cmd: string) => execSync(cmd, { cwd: CERT_DIR, stdio: "pipe" });
  run("openssl ecparam -name prime256v1 -genkey -noout -out ca.key");
  run('openssl req -x509 -new -key ca.key -sha256 -days 30 -subj "/CN=SnowBots Test CA/O=SnowBots" -out ca.pem -extensions v3_ca -config ca.cnf');
  run("openssl ecparam -name prime256v1 -genkey -noout -out leaf.ec.key");
  run("openssl pkcs8 -topk8 -nocrypt -in leaf.ec.key -out leaf.key");
  run('openssl req -new -key leaf.key -subj "/CN=SnowBots Test Signer/O=SnowBots" -out leaf.csr');
  run("openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -sha256 -out leaf.pem -extfile leaf.ext");
  fs.writeFileSync(path.join(CERT_DIR, "chain.pem"), fs.readFileSync(path.join(CERT_DIR, "leaf.pem")) + fs.readFileSync(path.join(CERT_DIR, "ca.pem")).toString());
}

// --- fake fal (storage + queue) for the real LoRA training path ---
const seen: { method: string; path: string; body: unknown }[] = [];
const fake = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  const url = req.url ?? "";
  const base = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  let body: unknown = null;
  try {
    body = raw.length && req.headers["content-type"]?.includes("json") ? JSON.parse(raw.toString()) : { bytes: raw.length };
  } catch {
    body = { bytes: raw.length };
  }
  seen.push({ method: req.method ?? "", path: url, body });
  const json = (obj: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  if (url.startsWith("/rest/storage/upload/initiate")) return json({ upload_url: `${base}/upload/ds.zip`, file_url: `${base}/files/ds.zip` });
  if (url === "/upload/ds.zip" && req.method === "PUT") return json({});
  if (url.startsWith("/fal/")) return json({ request_id: "train-1", status_url: `${base}/falq/status`, response_url: `${base}/falq/result` });
  if (url === "/falq/status") return json({ status: "COMPLETED" });
  if (url === "/falq/result") return json({ diffusers_lora_file: { url: `${base}/files/lora.safetensors` }, config_file: { url: `${base}/files/c.json` } });
  if (url === "/files/lora.safetensors") {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    return res.end(Buffer.alloc(1024, 7));
  }
  res.writeHead(404);
  res.end();
});

async function main() {
  makeTestCerts();
  const { createBot, getBotById, updateBotMeta } = await import("@/lib/services/bots");
  const sheet = await import("@/lib/media/character-sheet");
  const { runAssets } = await import("@/lib/media/jobs");
  const { onAssetSettled } = await import("@/lib/media/settle");
  const credits = await import("@/lib/services/credits");
  const photos = await import("@/lib/media/chat-photo");
  const { finalizeImage, blurPreview } = await import("@/lib/media/postprocess");
  const { readC2pa } = await import("@/lib/media/c2pa");
  const lora = await import("@/lib/media/lora");
  const { chainFor } = await import("@/lib/media/router");
  const { getDb, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const sharp = (await import("sharp")).default;

  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };
  const settle = (ids: string[]) => runAssets(ids, onAssetSettled);
  const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await fn()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  const db = await getDb();

  console.log("post-processing + provenance");
  const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="375"><rect width="100%" height="100%" fill="#4af"/></svg>`);
  const plain = await finalizeImage({ bytes: svg, mime: "image/svg+xml", model: "test/model", upscale: true });
  const meta = await sharp(Buffer.from(plain.bytes)).metadata();
  assert(meta.format === "jpeg" && plain.mime === "image/jpeg", "normalized to JPEG");
  assert(meta.xmp?.toString().includes("trainedAlgorithmicMedia"), "IPTC trainedAlgorithmicMedia XMP embedded");
  assert(plain.provenance === "xmp" && !plain.upscaled, "no C2PA without cert; SVG never upscaled");
  const preview = await blurPreview(plain.bytes);
  const pm = await sharp(Buffer.from(preview)).metadata();
  assert(pm.width === 480 && pm.height === 600, `blurred preview 480x600 (${pm.width}x${pm.height})`);

  process.env.C2PA_CERT_PEM = path.join(CERT_DIR, "chain.pem");
  process.env.C2PA_KEY_PEM = path.join(CERT_DIR, "leaf.key");
  const signed = await finalizeImage({ bytes: svg, mime: "image/svg+xml", model: "bfl/flux-2-pro", upscale: false });
  assert(signed.provenance === "xmp+c2pa", "C2PA signed when cert configured");
  const manifest = (await readC2pa(signed.bytes, "image/jpeg")) as { assertions?: { label: string; data: unknown }[] } | null;
  const actions = JSON.stringify(manifest?.assertions?.find((a) => a.label.startsWith("c2pa.actions"))?.data ?? {});
  assert(actions.includes("c2pa.created") && actions.includes("trainedAlgorithmicMedia"), "C2PA manifest: created + AI digital source type");
  delete process.env.C2PA_CERT_PEM;
  delete process.env.C2PA_KEY_PEM;

  console.log("setup bot + active sheet");
  const botId = await createBot({
    name: "Phase C",
    tagline: "t",
    persona: { personality: "Witty ski patroller", backstory: "Zermatt", speakingStyle: "Dry", greeting: "Hey", exampleDialogue: "", boundaries: "" },
  });
  const { sheetId, assetIds } = await sheet.startSheet(botId, "mid 30s man, short dark hair, beard, hazel eyes");
  await settle(assetIds);
  const [s1] = await sheet.listSheets(botId);
  await settle(await sheet.chooseAnchor(sheetId, s1.assets[0].id));
  await sheet.activateSheet(sheetId);
  const sheetRefs = (await sheet.listSheets(botId))[0].assets.filter((a) => a.kind === "sheet_ref");
  assert(sheetRefs.every((r) => r.storageKey?.endsWith(".jpg") && r.url?.startsWith("/api/media/")), "sheet refs stored as public JPEGs");

  console.log("pay-per-photo + edits");
  let bot = (await getBotById(botId))!;
  const user = `u_${Date.now()}`;
  const p1 = await photos.requestChatPhoto({ bot, endUserId: user, args: { scene: "ski patrol hut at sunrise", framing: "portrait" } });
  assert(p1.ok && !p1.locked && p1.balance === 25, "paid photo debited 5 of 30");
  if (!p1.ok) return;
  await waitFor(async () => (await photos.getPhotoForUser(p1.photoId, user))?.status === "succeeded");
  const [row1] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, p1.photoId));
  assert(row1.storageKey?.startsWith("private/") && row1.provenance === "xmp", "chat photo stored privately with provenance");
  assert(row1.previewKey === null, "no blurred preview for paid photos");

  const e1 = await photos.requestPhotoEdit({ bot, endUserId: user, args: { instruction: "change the jacket to a bright red parka" } });
  assert(e1.ok && e1.balance === 20, "edit accepted and debited 5");
  if (!e1.ok) return;
  const [erow] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, e1.photoId));
  assert(erow.kind === "edit" && erow.sourceAssetId === p1.photoId, "edit linked to source photo");
  assert(erow.referenceIds[0] === p1.photoId && erow.referenceIds[1] === s1.assets[0].id, "edit refs = [source, anchor]");
  assert(erow.promptText.startsWith("Edit this photo (the first image): change the jacket"), "edit prompt targets the source photo (reference 1)");
  await waitFor(async () => (await photos.getPhotoForUser(e1.photoId, user))?.status === "succeeded");
  const badEdit = await photos.requestPhotoEdit({ bot, endUserId: user, args: { instruction: "make them look like a teenage boy" } });
  assert(!badEdit.ok && badEdit.reason === "not_allowed", "unsafe edit instruction blocked");
  const noSrc = await photos.requestPhotoEdit({ bot, endUserId: `nobody_${Date.now()}`, args: { instruction: "make it night" } });
  assert(!noSrc.ok && noSrc.reason === "no_photo_to_edit", "edit with no prior photo rejected");

  console.log("blur-unlock paywall");
  await updateBotMeta(botId, { photoPricing: { mode: "blur_unlock", unlockCost: 7, freePerDay: 2 } });
  bot = (await getBotById(botId))!;
  const u2 = `u2_${Date.now()}`;
  await credits.ensureWelcomeGrant(u2);
  const l1 = await photos.requestChatPhoto({ bot, endUserId: u2, args: { scene: "gondola window with alpine view", framing: "selfie" } });
  assert(l1.ok && l1.locked && l1.cost === 0 && l1.unlockCost === 7, "locked photo is free to generate");
  if (!l1.ok) return;
  assert((await credits.getBalance(u2)) === 30, "no credits taken for locked photo");
  await waitFor(async () => (await photos.getPhotoForUser(l1.photoId, u2))?.status === "succeeded");
  let view = await photos.getPhotoForUser(l1.photoId, u2);
  assert(view?.locked && view.url === null && view.previewUrl?.endsWith("variant=preview"), "locked: only preview URL exposed");
  assert((await photos.photoKeyForUser(l1.photoId, u2, "full")) === null, "full image withheld while locked");
  assert((await photos.photoKeyForUser(l1.photoId, u2, "preview"))?.endsWith("-preview.jpg"), "blurred preview stored");
  const lockedEdit = await photos.requestPhotoEdit({ bot, endUserId: u2, args: { instruction: "make it snowing" } });
  assert(!lockedEdit.ok && lockedEdit.reason === "locked_source", "cannot edit a locked photo");
  assert((await photos.unlockPhoto(l1.photoId, "intruder", bot)).ok === false, "other users cannot unlock");
  const un = await photos.unlockPhoto(l1.photoId, u2, bot);
  assert(un.ok && un.balance === 23, "unlock debits 7");
  const un2 = await photos.unlockPhoto(l1.photoId, u2, bot);
  assert(un2.ok && (await credits.getBalance(u2)) === 23, "second unlock is free (idempotent)");
  view = await photos.getPhotoForUser(l1.photoId, u2);
  assert(!view?.locked && view?.url === `/api/photos/${l1.photoId}/image`, "unlocked: full URL exposed");
  const l2 = await photos.requestChatPhoto({ bot, endUserId: u2, args: { scene: "apres-ski bar", framing: "portrait" } });
  assert(l2.ok, "second free photo ok");
  const l3 = await photos.requestChatPhoto({ bot, endUserId: u2, args: { scene: "snowy forest", framing: "portrait" } });
  assert(!l3.ok && l3.reason === "daily_limit", "daily free cap enforced");
  if (l2.ok) await waitFor(async () => (await photos.getPhotoForUser(l2.photoId, u2))?.status === "succeeded");

  console.log("LoRA training (mock)");
  const notReady = await lora.startLoraTraining("sheet_missing");
  assert(!notReady.ok, "unknown sheet rejected");
  const t1 = await lora.startLoraTraining(sheetId);
  assert(t1.ok && t1.mock, "mock training started");
  assert(await lora.pollLoraTraining(sheetId) === "ready", "mock training completes");
  let [srow] = await db.select().from(schema.characterSheets).where(eq(schema.characterSheets.id, sheetId));
  assert(srow.loraStatus === "ready" && srow.loraTrigger?.startsWith("snwbt"), `LoRA ready with trigger ${srow.loraTrigger}`);

  console.log("LoRA training (real path against fake fal)");
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const port = (fake.address() as { port: number }).port;
  process.env.FAL_KEY = "test-fal";
  process.env.FAL_QUEUE_BASE = `http://127.0.0.1:${port}/fal`;
  process.env.FAL_REST_BASE = `http://127.0.0.1:${port}/rest`;
  const realChain = chainFor("chat_standard", "standard", { lora: true });
  assert(realChain[0].model === "fal-ai/flux-2/lora", "standard chat route starts with fal flux-2/lora when LoRA ready");
  process.env.BFL_API_KEY = "test-bfl";
  const premChain = chainFor("chat_premium", "standard", { lora: true }).map((c) => `${c.provider}:${c.model}`);
  assert(premChain[0] === "bfl:flux-2-pro" && premChain[1] === "fal:fal-ai/flux-2/lora", `premium keeps BFL first, LoRA second (${premChain.join(" → ")})`);
  delete process.env.BFL_API_KEY;
  // Pretend the refs came from a real provider so they are eligible training data.
  await db.update(schema.mediaAssets).set({ provider: "bfl" }).where(eq(schema.mediaAssets.sheetId, sheetId));
  await db.update(schema.characterSheets).set({ loraStatus: "none" }).where(eq(schema.characterSheets.id, sheetId));
  const t2 = await lora.startLoraTraining(sheetId);
  assert(t2.ok && !t2.mock, "real training submitted");
  const upload = seen.find((x) => x.path === "/upload/ds.zip");
  assert(upload && (upload.body as { bytes: number }).bytes > 1000, "dataset zip uploaded to fal CDN");
  const submit = seen.find((x) => x.path === "/fal/fal-ai/flux-2-trainer-v2")?.body as Record<string, unknown> | undefined;
  assert(submit?.image_data_url && String(submit.default_caption).startsWith("photo of snwbt") && submit.steps === 1000, "trainer called with zip URL, trigger caption, steps");
  assert(await lora.pollLoraTraining(sheetId) === "ready", "training result processed");
  [srow] = await db.select().from(schema.characterSheets).where(eq(schema.characterSheets.id, sheetId));
  assert(srow.loraUrl?.endsWith("/files/lora.safetensors") && srow.loraStorageKey?.startsWith("private/"), "weights URL saved + private copy stored");

  console.log("\nALL PASSED");
  fake.close();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  fake.close();
  process.exit(1);
});

export {};
