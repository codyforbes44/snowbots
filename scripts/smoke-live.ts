// Live smoke test against the REAL provider APIs using web/.env.local.
// Run: npx tsx --conditions=react-server --env-file=.env.local scripts/smoke-live.ts [--image] [--video] [--xai-video]
//   (no flags)   free checks only: key auth + response shapes (Firecrawl scrape ~1 credit, Zernio accounts, ManyChat page info, xAI models)
//   --image      one BFL FLUX.2 image (~$0.03) — also used as the video start frame
//   --video      one fal Kling 5s clip (~$0.30-0.60). Implies --image.
//   --xai-video  one xAI Grok Imagine 5s clip. Implies --image.
// Outputs land in .data/smoke/. Never prints secrets.
import fs from "node:fs";
import path from "node:path";

export {};

const args = new Set(process.argv.slice(2));
const wantVideo = args.has("--video");
const wantXaiVideo = args.has("--xai-video");
const wantImage = args.has("--image") || wantVideo || wantXaiVideo;
const OUT = path.resolve(".data/smoke");
fs.mkdirSync(OUT, { recursive: true });

type Result = { name: string; status: "ok" | "fail" | "skip"; detail: string };
const results: Result[] = [];
const has = (k: string) => Boolean(process.env[k]?.trim());
const mask = (s: string) => s.replace(/(key|token|secret|bearer)[^\s"]*/gi, "$1***");

async function check(name: string, needs: string[], fn: () => Promise<string>) {
  const missing = needs.filter((k) => !has(k));
  if (missing.length) return results.push({ name, status: "skip", detail: `missing ${missing.join(", ")}` });
  const t = Date.now();
  try {
    const detail = await fn();
    results.push({ name, status: "ok", detail: `${detail} (${((Date.now() - t) / 1000).toFixed(1)}s)` });
  } catch (e) {
    results.push({ name, status: "fail", detail: mask(String((e as Error).message ?? e)).slice(0, 400) });
  }
  const r = results[results.length - 1];
  console.log(`${r.status === "ok" ? "✓" : "✗"} ${name}: ${r.detail}`);
}

async function main() {
  console.log(`keys: ${["OPENROUTER_API_KEY", "OPENAI_API_KEY", "BFL_API_KEY", "FAL_KEY", "XAI_API_KEY", "MANYCHAT_API_KEY", "ZERNIO_API_KEY", "FIRECRAWL_API_KEY", "APP_SECRET"].map((k) => `${k}=${has(k) ? "set" : "—"}`).join(" ")}\n`);

  // ---- Free / near-free checks ------------------------------------------------
  await check("Firecrawl v2 scrape", ["FIRECRAWL_API_KEY"], async () => {
    const { scrapeUrl } = await import("@/lib/knowledge/firecrawl");
    const r = await scrapeUrl("https://example.com");
    if (r.via !== "firecrawl") throw new Error(`fell back to ${r.via}`);
    if (!/documentation examples/i.test(r.markdown)) throw new Error(`unexpected markdown: ${r.markdown.slice(0, 120)}`);
    return `title="${r.title}", ${r.markdown.length} chars`;
  });

  await check("Zernio accounts", ["ZERNIO_API_KEY"], async () => {
    const { zernioListAccounts } = await import("@/lib/social/zernio");
    const accts = await zernioListAccounts(process.env.ZERNIO_API_KEY!);
    return `${accts.length} account(s): ${accts.map((a) => `${a.platform}${a.username ? `@${a.username}` : ""}`).join(", ") || "none connected"}`;
  });

  await check("ManyChat page info", ["MANYCHAT_API_KEY"], async () => {
    const base = process.env.MANYCHAT_API_BASE ?? "https://api.manychat.com";
    const res = await fetch(`${base}/fb/page/getInfo`, { headers: { Authorization: `Bearer ${process.env.MANYCHAT_API_KEY}`, accept: "application/json" } });
    const body = (await res.json().catch(() => ({}))) as { status?: string; data?: { name?: string; id?: number }; message?: string };
    if (!res.ok || body.status !== "success") throw new Error(`${res.status} ${body.message ?? JSON.stringify(body).slice(0, 200)}`);
    return `page "${body.data?.name}" (${body.data?.id})`;
  });

  await check("xAI models", ["XAI_API_KEY"], async () => {
    const base = process.env.XAI_API_BASE ?? "https://api.x.ai/v1";
    const ids: string[] = [];
    for (const p of ["/models", "/image-generation-models", "/video-generation-models"]) {
      const res = await fetch(`${base}${p}`, { headers: { Authorization: `Bearer ${process.env.XAI_API_KEY}` } });
      if (res.status === 401 || res.status === 403) throw new Error(`auth ${res.status}`);
      if (!res.ok) continue;
      const j = (await res.json()) as { data?: { id: string }[]; models?: { id: string }[] };
      ids.push(...(j.data ?? j.models ?? []).map((m) => m.id));
    }
    const img = process.env.XAI_IMAGE_MODEL ?? "grok-imagine-image-2.0";
    const vid = process.env.XAI_VIDEO_MODEL ?? "grok-imagine-video";
    const imagine = ids.filter((i) => /imag|video/i.test(i));
    return `imagine models: ${imagine.join(", ") || "(none listed)"}; configured image=${img}${ids.includes(img) ? " ✓" : " ?"} video=${vid}${ids.includes(vid) ? " ✓" : " ?"}`;
  });

  await check("Chat LLM (OpenRouter)", ["OPENROUTER_API_KEY"], async () => {
    const { generateText } = await import("ai");
    const { resolveModel } = await import("@/lib/ai/router");
    const { model, label } = resolveModel("standard", "fast");
    const r = await generateText({ model, prompt: "Reply with exactly: snow ok", maxTokens: 10 });
    return `${label}: "${r.text.trim()}"`;
  });

  // ---- Paid checks ----------------------------------------------------------
  let still: { bytes: Uint8Array; mime: string } | null = null;
  const cached = path.join(OUT, "bfl.jpg");
  if (wantImage && !args.has("--image") && fs.existsSync(cached)) {
    still = { bytes: fs.readFileSync(cached), mime: "image/jpeg" };
    console.log("(reusing .data/smoke/bfl.jpg as the start frame; pass --image to regenerate)");
  } else if (wantImage) {
    await check("BFL FLUX.2 image", ["BFL_API_KEY"], async () => {
      const { bflProvider } = await import("@/lib/media/providers/bfl");
      const model = process.env.SMOKE_BFL_MODEL ?? "flux-2-pro";
      const r = await bflProvider.generate(
        { prompt: "Photorealistic portrait of a smiling woman in her late 20s with auburn hair and a knit beanie on a snowy ski slope, golden hour, 85mm", references: [], aspectRatio: "4:5", seed: 42 },
        model,
      );
      still = { bytes: r.bytes, mime: r.mime };
      fs.writeFileSync(path.join(OUT, "bfl.jpg"), r.bytes);
      return `${model} ${r.width}x${r.height}, ${(r.bytes.length / 1024).toFixed(0)}KB, cost=${r.costCredits ?? "?"} → .data/smoke/bfl.jpg`;
    });
    if (!still && fs.existsSync(path.join(OUT, "bfl.jpg"))) still = { bytes: fs.readFileSync(path.join(OUT, "bfl.jpg")), mime: "image/jpeg" };
  }

  const runVideo = async (provider: "fal" | "xai", model: string) => {
    if (!still) throw new Error("no start frame (BFL image failed or skipped)");
    const { VIDEO_PROVIDERS } = await import("@/lib/media/providers/video");
    const p = VIDEO_PROVIDERS[provider];
    const handle = await p.submit({ prompt: "She smiles warmly and waves at the camera, gentle snowfall, subtle camera push-in", image: still, durationSec: 5, aspectRatio: "4:5" }, model);
    const started = Date.now();
    while (Date.now() - started < 15 * 60_000) {
      await new Promise((r) => setTimeout(r, 8000));
      const c = await p.check(handle, model);
      if (c.state === "done") {
        const file = path.join(OUT, `${provider}.mp4`);
        fs.writeFileSync(file, c.bytes);
        return `${model} ${c.mime} ${(c.bytes.length / 1024).toFixed(0)}KB in ${Math.round((Date.now() - started) / 1000)}s → .data/smoke/${provider}.mp4`;
      }
      if (c.state === "failed") throw new Error(`${c.moderated ? "MODERATED: " : ""}${c.error}`);
      process.stdout.write(".");
    }
    throw new Error("timed out after 15 min");
  };
  if (wantVideo) await check("fal Kling video", ["FAL_KEY"], () => runVideo("fal", process.env.FAL_VIDEO_MODEL ?? "fal-ai/kling-video/v3/standard/image-to-video"));
  if (wantXaiVideo) await check("xAI Grok Imagine video", ["XAI_API_KEY"], () => runVideo("xai", process.env.XAI_VIDEO_MODEL ?? "grok-imagine-video"));

  console.log("\nSummary:");
  for (const r of results) console.log(`  ${r.status === "ok" ? "✅" : r.status === "skip" ? "⏭️ " : "❌"} ${r.name} — ${r.detail}`);
  process.exit(results.some((r) => r.status === "fail") ? 1 : 0);
}

main().catch((e) => {
  console.error(mask(String(e)));
  process.exit(1);
});
