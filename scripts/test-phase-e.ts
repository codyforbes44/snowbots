// Headless tests for Phase E: Comfy Cloud adapter (fake local server), Mature routing isolation,
// and the fail-closed Mature image moderation gate.
// Run: npx tsx --conditions=react-server scripts/test-phase-e.ts
process.env.PGLITE_DIR = "./.data/test-pglite-e";
process.env.MEDIA_DIR = "./.data/test-media-e";
delete process.env.OPENROUTER_API_KEY;
delete process.env.MATURE_IMAGE_MODERATION;

import http from "node:http";
import type { AddressInfo } from "node:net";

async function main() {
  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`ASSERT: ${msg}`);
    console.log(`  ✓ ${msg}`);
  };
  const { readFileSync } = await import("node:fs");
  const sharp = (await import("sharp")).default;
  const png = await sharp({ create: { width: 64, height: 80, channels: 3, background: { r: 200, g: 120, b: 90 } } }).png().toBuffer();

  // --- fake Comfy Cloud ----------------------------------------------------
  const seen: { method: string; url: string; auth?: string; body?: string }[] = [];
  let mode: "ok" | "blocked" | "failed" = "ok";
  let polls = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.method === "POST" && req.url === "/api/v2/jobs") {
        if (mode === "blocked") return res.writeHead(451).end(JSON.stringify({ error: { code: "content_blocked" } }));
        polls = 0;
        return res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: "job_1", status: "queued" }));
      }
      if (req.method === "GET" && req.url === "/api/v2/jobs/job_1") {
        polls++;
        if (polls < 2) return res.writeHead(200).end(JSON.stringify({ id: "job_1", status: "running" }));
        if (mode === "failed") return res.writeHead(200).end(JSON.stringify({ id: "job_1", status: "failed", error: { code: "oom", message: "out of memory" } }));
        return res.writeHead(200).end(
          JSON.stringify({ id: "job_1", status: "succeeded", outputs: [{ type: "image", id: "asset_1", url: `${origin}/signed/out.png`, content_type: "image/png" }] }),
        );
      }
      if (req.url === "/signed/out.png") return res.writeHead(200, { "content-type": "image/png" }).end(png);
      res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.COMFY_API_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const { fillWorkflow, comfyProvider, COMFY_SAFETY_NEGATIVE } = await import("@/lib/media/providers/comfy");
  const { ContentModeratedError } = await import("@/lib/media/providers/types");
  const { chainFor } = await import("@/lib/media/router");

  console.log("workflow templating");
  const tpl = readFileSync("comfy-workflows/txt2img-sdxl.json", "utf8");
  const g = fillWorkflow(tpl, { prompt: "p", negative: "n", seed: 42, width: 896, height: 1120, checkpoint: "model.safetensors" }) as Record<
    string,
    { inputs: Record<string, unknown> }
  >;
  assert(g["3"].inputs.seed === 42 && g["5"].inputs.width === 896, "whole-value placeholders become numbers");
  assert(g["4"].inputs.ckpt_name === "model.safetensors" && g["7"].inputs.text === "n", "strings substituted");
  let threw = false;
  try {
    fillWorkflow(tpl, { prompt: "p", negative: "n", seed: 1, width: 1, height: 1 });
  } catch (e) {
    threw = /checkpoint/.test(String(e));
  }
  assert(threw, "missing placeholder value is a clear error (COMFY_CHECKPOINT)");
  const ref = fillWorkflow('{"1":{"inputs":{"image":"{{ref_image}}"}}}', { ref_image: { __type: "core/ASSET", info: { id: "a1" } } }) as Record<string, { inputs: { image: unknown } }>;
  assert((ref["1"].inputs.image as { info: { id: string } }).info.id === "a1", "{{ref_image}} becomes a core/ASSET reference");
  assert(/child/.test(COMFY_SAFETY_NEGATIVE) && /teen/.test(COMFY_SAFETY_NEGATIVE), "safety negative carries the age-regression guard");

  console.log("Mature routing isolation");
  process.env.MEDIA_CHAIN_MATURE = "bfl:flux-2-pro,comfy:txt2img-sdxl";
  threw = false;
  try {
    chainFor("chat_standard", "mature");
  } catch (e) {
    threw = /SFW-only/.test(String(e));
  }
  assert(threw, "a SFW provider in MEDIA_CHAIN_MATURE is rejected outright");
  process.env.MEDIA_CHAIN_MATURE = "comfy:txt2img-sdxl";
  delete process.env.COMFY_API_KEY;
  threw = false;
  try {
    chainFor("chat_standard", "mature");
  } catch {
    threw = true;
  }
  assert(threw, "no Comfy key → Mature has no provider (never falls back to mock or SFW)");
  process.env.COMFY_API_KEY = "comfyui-test-key";
  process.env.COMFY_CHECKPOINT = "model.safetensors";
  const chain = chainFor("chat_standard", "mature");
  assert(chain.length === 1 && chain[0].provider === "comfy", "Mature chain = comfy only");
  assert(!chainFor("chat_standard", "standard").some((e) => e.provider === "comfy"), "Standard chains don't include comfy by default");

  console.log("Comfy Cloud adapter (fake server)");
  const req = { prompt: "adult woman, 30, on a balcony", references: [], aspectRatio: "4:5" as const, seed: 7 };
  const out = await comfyProvider.generate(req, "txt2img-sdxl");
  assert(out.bytes[0] === 0x89 && out.mime === "image/png" && out.model === "comfy/txt2img-sdxl", "submit → poll → download output");
  const submit = seen.find((s) => s.method === "POST" && s.url === "/api/v2/jobs")!;
  assert(submit.auth === "Bearer comfyui-test-key", "Bearer auth on API calls");
  const sent = JSON.parse(submit.body!).workflow;
  assert(sent["3"].inputs.seed === 7 && String(sent["7"].inputs.text).includes("underage"), "seed + safety negative sent in the graph");
  const dl = seen.find((s) => s.url === "/signed/out.png")!;
  assert(!dl.auth, "signed output URL fetched WITHOUT the API key");
  mode = "blocked";
  threw = false;
  try {
    await comfyProvider.generate(req, "txt2img-sdxl");
  } catch (e) {
    threw = e instanceof ContentModeratedError;
  }
  assert(threw, "451 content_blocked → ContentModeratedError (no fallback)");
  mode = "failed";
  threw = false;
  try {
    await comfyProvider.generate(req, "txt2img-sdxl");
  } catch (e) {
    threw = /out of memory/.test(String(e)) && !(e instanceof ContentModeratedError);
  }
  assert(threw, "failed job surfaces the Comfy error");
  threw = false;
  try {
    await comfyProvider.generate(req, "../../etc/passwd");
  } catch (e) {
    threw = /Invalid Comfy workflow name/.test(String(e));
  }
  assert(threw, "workflow names can't traverse paths");
  mode = "ok";

  console.log("Mature image moderation (fails closed)");
  const { createBot } = await import("@/lib/services/bots");
  const { runAsset } = await import("@/lib/media/jobs");
  const { setMatureImageCheckerForTests } = await import("@/lib/safety/mature-image");
  const qa = await import("@/lib/media/qa");
  const { matureReadiness } = await import("@/lib/safety/age");
  const { getDb, schema } = await import("@/lib/db");
  const { newId } = await import("@/lib/ids");
  const { eq } = await import("drizzle-orm");
  let graded = 0;
  qa.setQaGraderForTests(async () => {
    graded++;
    return null;
  });

  assert(!matureReadiness().images, "Mature images not ready without a moderation vendor");
  const botId = await createBot({
    name: "Mature E",
    tagline: "t",
    contentTier: "mature",
    persona: { personality: "x", backstory: "x", speakingStyle: "x", greeting: "Hi", exampleDialogue: "", boundaries: "" },
  });
  const db = await getDb();
  const job = async () => {
    const id = newId("img");
    await db.insert(schema.mediaAssets).values({
      id,
      botId,
      kind: "chat_photo",
      route: "chat_standard",
      prompt: { identity: "x", shot: "s", scene: "s", camera: "c", lighting: "l", style: "st" },
      promptText: "adult woman, 30, on a balcony",
      aspectRatio: "4:5",
      seed: 3,
    });
    await runAsset(id);
    return (await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)))[0];
  };
  let a = await job();
  assert(a.status === "blocked" && !a.storageKey && /moderation/.test(a.error ?? ""), "no vendor → Mature image blocked, nothing stored");
  setMatureImageCheckerForTests(async () => ({ allowed: false, reason: "possible minor" }));
  a = await job();
  assert(a.status === "blocked" && /possible minor/.test(a.error ?? ""), "vendor flag → blocked");
  setMatureImageCheckerForTests(async () => {
    throw new Error("vendor down");
  });
  a = await job();
  assert(a.status === "blocked", "vendor error → blocked (fails closed)");
  setMatureImageCheckerForTests(async () => ({ allowed: true, vendor: "test" }));
  a = await job();
  assert(a.status === "succeeded" && a.provider === "comfy" && Boolean(a.storageKey), "vendor pass → stored");
  assert(graded === 0, "Mature images are never sent to the SFW vision QA");

  setMatureImageCheckerForTests(null);
  qa.setQaGraderForTests(null);
  server.close();
  console.log("\nPhase E: all checks passed ✅");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
