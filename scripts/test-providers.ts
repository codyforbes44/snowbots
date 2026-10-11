// Contract test for BFL + fal adapters and router fallback against a local fake API.
// Run: npx tsx --conditions=react-server scripts/test-providers.ts
import http from "node:http";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const seen: { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
let bflMode: "ok" | "fail" | "moderated" = "ok";
let xaiMode: "ok" | "moderated" = "ok";
const polls = new Map<string, number>();

const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const url = req.url ?? "";
  seen.push({ path: url, headers: req.headers, body });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const json = (code: number, obj: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };

  // --- fake BFL ---
  if (url.startsWith("/bfl/v1/") && req.method === "POST") {
    if (bflMode === "fail") return json(500, { detail: "boom" });
    return json(200, { id: "bfl-1", polling_url: `${base}/bfl/poll/bfl-1`, cost: 7 });
  }
  if (url.startsWith("/bfl/poll/")) {
    const n = (polls.get(url) ?? 0) + 1;
    polls.set(url, n);
    if (bflMode === "moderated") return json(200, { status: "Content Moderated" });
    if (n < 2) return json(200, { status: "Pending" });
    return json(200, { status: "Ready", result: { sample: `${base}/files/out.jpg`, seed: 42 } });
  }
  // --- fake xAI ---
  if (url.startsWith("/xai/images/")) {
    if (xaiMode === "moderated") return json(400, { error: "Generated image rejected by content moderation." });
    return json(200, { data: [{ b64_json: JPEG.toString("base64"), mime_type: "image/jpeg" }] });
  }
  // --- fake fal queue ---
  if (url.startsWith("/fal/") && req.method === "POST") {
    const result = url.includes("seedvr") ? "upscale-result" : "result";
    return json(200, { request_id: "fal-1", status_url: `${base}/falq/status`, response_url: `${base}/falq/${result}` });
  }
  if (url === "/falq/status") return json(200, { status: "COMPLETED" });
  if (url === "/falq/result") return json(200, { images: [{ url: `${base}/files/out.jpg`, width: 896, height: 1120 }], seed: 7 });
  if (url === "/falq/upscale-result") return json(200, { image: { url: `${base}/files/out.jpg`, width: 1792, height: 2240 }, seed: 1 });
  if (url === "/files/out.jpg") {
    res.writeHead(200, { "content-type": "image/jpeg" });
    return res.end(JPEG);
  }
  json(404, {});
});

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  process.env.BFL_API_KEY = "test-bfl";
  process.env.FAL_KEY = "test-fal";
  process.env.BFL_API_BASE = `http://127.0.0.1:${port}/bfl/v1`;
  process.env.FAL_QUEUE_BASE = `http://127.0.0.1:${port}/fal`;
  process.env.XAI_API_KEY = "test-xai";
  process.env.XAI_API_BASE = `http://127.0.0.1:${port}/xai`;

  const { generateWithFallback, chainFor } = await import("@/lib/media/router");
  const { ContentModeratedError } = await import("@/lib/media/providers/types");
  const assert = (c: unknown, m: string) => {
    if (!c) throw new Error(`ASSERT: ${m}`);
    console.log(`  ✓ ${m}`);
  };
  const ref = { bytes: new Uint8Array(JPEG), mime: "image/jpeg" };

  console.log("BFL primary path");
  const chain = chainFor("sheet", "standard");
  assert(chain[0].provider === "bfl" && chain[0].model === "flux-2-max", "sheet route starts with bfl:flux-2-max");
  const r1 = await generateWithFallback(chain, { prompt: "p", references: [ref, ref], aspectRatio: "4:5", seed: 1 });
  const bflReq = seen.find((s) => s.path === "/bfl/v1/flux-2-max")!;
  assert(bflReq.headers["x-key"] === "test-bfl", "x-key header sent");
  assert(typeof bflReq.body.input_image === "string" && typeof bflReq.body.input_image_2 === "string", "refs → input_image, input_image_2 (base64)");
  assert(bflReq.body.width === 896 && bflReq.body.height === 1120 && bflReq.body.disable_pup === true, "dims + disable_pup");
  assert(r1.provider === "bfl" && r1.seed === 42 && r1.costCredits === 7 && r1.bytes.length === JPEG.length, "result downloaded with seed + cost");

  console.log("fallback to fal when BFL fails");
  bflMode = "fail";
  seen.length = 0;
  const r2 = await generateWithFallback(chain, { prompt: "p", references: [ref], aspectRatio: "4:5" });
  assert(r2.provider === "fal" && r2.model === "fal-ai/flux-2-pro/edit", `fell back to fal edit endpoint (${r2.model})`);
  const falReq = seen.find((s) => s.path.startsWith("/fal/"))!;
  assert(falReq.headers.authorization === "Key test-fal", "fal Key auth header");
  assert(Array.isArray(falReq.body.image_urls) && String((falReq.body.image_urls as string[])[0]).startsWith("data:image/jpeg;base64,"), "refs → image_urls data URIs");

  console.log("moderation stops the chain (no provider shopping)");
  bflMode = "moderated";
  seen.length = 0;
  let moderated = false;
  try {
    await generateWithFallback([{ provider: "bfl", model: "flux-2-pro" }, { provider: "fal", model: "fal-ai/flux-2-pro" }], {
      prompt: "p",
      references: [],
      aspectRatio: "1:1",
    });
  } catch (e) {
    moderated = e instanceof ContentModeratedError;
  }
  assert(moderated, "ContentModeratedError raised");
  assert(!seen.some((s) => s.path.startsWith("/fal/")), "fal was NOT called after moderation");

  console.log("xAI Grok Imagine adapter");
  seen.length = 0;
  const x1 = await generateWithFallback([{ provider: "xai", model: "grok-imagine-image-2.0" }], {
    prompt: "p",
    references: [ref, ref],
    aspectRatio: "4:5",
  });
  const xReq = seen.find((s) => s.path === "/xai/images/edits")!;
  assert(xReq?.headers.authorization === "Bearer test-xai", "refs → /images/edits with Bearer auth");
  assert(Array.isArray(xReq.body.images) && (xReq.body.images as { url: string }[])[0].url.startsWith("data:image/jpeg;base64,"), "multi-ref → images[] data URIs");
  assert(xReq.body.response_format === "b64_json" && xReq.body.aspect_ratio === "4:5", "b64_json + aspect_ratio");
  assert(x1.provider === "xai" && x1.bytes.length === JPEG.length, "b64 image decoded");
  seen.length = 0;
  await generateWithFallback([{ provider: "xai", model: "grok-imagine-image-2.0" }], { prompt: "p", references: [], aspectRatio: "1:1" });
  assert(seen.some((s) => s.path === "/xai/images/generations"), "no refs → /images/generations");
  xaiMode = "moderated";
  let xModerated = false;
  try {
    await generateWithFallback([{ provider: "xai", model: "grok-imagine-image-2.0" }, { provider: "fal", model: "fal-ai/flux-2" }], {
      prompt: "p",
      references: [],
      aspectRatio: "1:1",
    });
  } catch (e) {
    xModerated = e instanceof ContentModeratedError;
  }
  assert(xModerated, "xAI moderation → ContentModeratedError, no fallback");
  xaiMode = "ok";

  console.log("fal LoRA + upscale");
  seen.length = 0;
  const lr = await generateWithFallback(chainFor("chat_standard", "standard", { lora: true }), {
    prompt: "selfie at the lodge",
    references: [ref, ref, ref, ref, ref],
    aspectRatio: "4:5",
    lora: { url: "https://example.com/l.safetensors", scale: 0.9, trigger: "snwbtabc" },
  });
  const lReq = seen.find((s) => s.path.startsWith("/fal/"))!;
  assert(lr.model === "fal-ai/flux-2/lora/edit" && lReq.path === "/fal/fal-ai/flux-2/lora/edit", "LoRA + refs → flux-2/lora/edit");
  assert((lReq.body.image_urls as string[]).length === 4, "lora/edit capped at 4 refs");
  assert(JSON.stringify(lReq.body.loras) === JSON.stringify([{ path: "https://example.com/l.safetensors", scale: 0.9 }]), "loras param");
  assert(String(lReq.body.prompt).startsWith("snwbtabc, "), "trigger token prepended");
  seen.length = 0;
  const noLora = chainFor("chat_standard", "standard", { lora: true });
  await generateWithFallback(noLora, { prompt: "p", references: [], aspectRatio: "1:1" });
  assert(!seen.some((s) => s.path.includes("/lora")), "LoRA entry skipped when request has no LoRA");
  const { falUpscale } = await import("@/lib/media/providers/fal");
  seen.length = 0;
  const up = await falUpscale(new Uint8Array(JPEG), "image/jpeg");
  const uReq = seen.find((s) => s.path.startsWith("/fal/"))!;
  assert(uReq.path === "/fal/fal-ai/seedvr/upscale/image" && uReq.body.upscale_factor === 2, "SeedVR 2x upscale request");
  assert(up?.width === 1792 && up.bytes.length === JPEG.length, "upscaled image downloaded");

  console.log("FLUX.1 Kontext edits");
  bflMode = "ok";
  const editChain = chainFor("edit", "standard");
  assert(
    editChain[0].model === "flux-kontext-pro" && editChain[1].model === "fal-ai/flux-pro/kontext" && editChain[2].model === "flux-2-pro",
    "edit route: bfl Kontext → fal Kontext → FLUX.2 multi-ref",
  );
  seen.length = 0;
  const src = { bytes: new Uint8Array([...JPEG, 1]), mime: "image/jpeg" };
  const k1 = await generateWithFallback(editChain, { prompt: "now at the beach", references: [src, ref], aspectRatio: "4:5", seed: 3 });
  const kReq = seen.find((s) => s.path === "/bfl/v1/flux-kontext-pro")!;
  assert(kReq && kReq.body.input_image === Buffer.from(src.bytes).toString("base64"), "Kontext gets the source photo as input_image");
  assert(!("input_image_2" in kReq.body) && !("width" in kReq.body) && !("aspect_ratio" in kReq.body), "single image, no size params (keeps source framing)");
  assert(kReq.body.prompt_upsampling === false && kReq.body.seed === 3, "no prompt upsampling, seed passed");
  assert(k1.provider === "bfl" && k1.model === "flux-kontext-pro" && k1.width === undefined, "result from BFL Kontext");
  bflMode = "fail";
  seen.length = 0;
  const k2 = await generateWithFallback(editChain, { prompt: "now at the beach", references: [src, ref], aspectRatio: "4:5" });
  const fkReq = seen.find((s) => s.path.startsWith("/fal/"))!;
  assert(fkReq.path === "/fal/fal-ai/flux-pro/kontext" && k2.model === "fal-ai/flux-pro/kontext", "falls back to fal Kontext (no /edit suffix)");
  assert(String(fkReq.body.image_url).startsWith("data:image/jpeg;base64,") && !("image_urls" in fkReq.body) && !("image_size" in fkReq.body), "fal Kontext: image_url, no image_size");
  assert(fkReq.body.safety_tolerance === "2", "fal Kontext safety_tolerance is a string enum");
  seen.length = 0;
  let noSrc = "";
  try {
    await generateWithFallback([{ provider: "fal", model: "fal-ai/flux-pro/kontext" }], { prompt: "p", references: [], aspectRatio: "1:1" });
  } catch (e) {
    noSrc = e instanceof Error ? e.message : "";
  }
  assert(noSrc.includes("Kontext needs a source image") && !seen.length, "Kontext without a source image fails before any API call");
  bflMode = "ok";

  console.log("\nALL PASSED");
  server.close();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
