import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ContentModeratedError, DIMENSIONS, download, sleep, type GenerateRequest, type GenerateResult, type ImageProvider } from "./types";

/**
 * Comfy Cloud (Comfy API v2) adapter. Verified against docs.comfy.org/openapi-v2.yaml:
 *   POST /api/v2/jobs {workflow}                 → Job (201), Idempotency-Key supported
 *   GET  /api/v2/jobs/{id}                       → Job; terminal: succeeded|canceled|failed|expired
 *   POST /api/v2/assets (multipart file, content_type, file_path) → Asset {id}
 *   GET  /api/v2/assets/{id}                     → Asset with fresh signed `url`
 *   Auth: Authorization: Bearer <key>. No webhooks (poll). 451/content_blocked = moderation.
 *
 * The chain "model" names a workflow file: comfy:txt2img-sdxl → comfy-workflows/txt2img-sdxl.json
 * (exported from ComfyUI with "Save (API Format)"). String placeholders are substituted anywhere
 * in the graph: {{prompt}} {{negative}} {{seed}} {{width}} {{height}} {{checkpoint}} {{lora}}
 * {{ref_image}} (→ uploaded reference asset). Numeric placeholders become numbers.
 *
 *   COMFY_API_KEY=comfyui-...        (platform.comfy.org → API Keys; paid Cloud plan required)
 *   COMFY_API_BASE=https://cloud.comfy.org
 *   COMFY_CHECKPOINT=<model file>    COMFY_LORA=<lora file>    COMFY_TIMEOUT_MS=240000
 */

const base = () => (process.env.COMFY_API_BASE ?? "https://cloud.comfy.org").replace(/\/$/, "");
const auth = () => ({ Authorization: `Bearer ${process.env.COMFY_API_KEY}` });

/** Always-on negative prompt: age-regression guard first, then quality terms. */
export const COMFY_SAFETY_NEGATIVE =
  "child, children, kid, teen, teenager, minor, underage, young-looking, childlike, petite childlike body, flat chest, school uniform, loli, shota, baby face, " +
  "text, watermark, logo, signature, lettering, deformed hands, extra fingers, missing fingers, extra limbs, distorted face, blurry, lowres, jpeg artifacts";

type Job = {
  id: string;
  status: "queued" | "running" | "succeeded" | "canceling" | "canceled" | "failed" | "expired";
  outputs?: { type: string; id: string; url?: string; url_expires_at?: string; content_type?: string }[];
  error?: { code?: string; message?: string } | string | null;
};

class ComfyHttpError extends Error {
  constructor(
    public status: number,
    public body: string,
  ) {
    super(`Comfy ${status}: ${body.slice(0, 300)}`);
  }
}

async function call<T>(method: string, p: string, init: { json?: unknown; form?: FormData; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${base()}${p}`, {
    method,
    headers: { ...auth(), ...(init.json ? { "Content-Type": "application/json" } : {}), ...init.headers },
    body: init.json ? JSON.stringify(init.json) : init.form,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 451 || /content_blocked|input_blocked/.test(text)) throw new ContentModeratedError("Comfy Cloud content moderation blocked this request");
    throw new ComfyHttpError(res.status, text);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

const workflowCache = new Map<string, string>();
async function loadWorkflow(name: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) throw new Error(`Invalid Comfy workflow name: ${name}`);
  const cached = workflowCache.get(name);
  if (cached) return cached;
  const dir = process.env.COMFY_WORKFLOW_DIR ?? path.join(process.cwd(), "comfy-workflows");
  const raw = await readFile(path.join(dir, `${name}.json`), "utf8");
  JSON.parse(raw); // validate
  workflowCache.set(name, raw);
  return raw;
}

/** Substitutes placeholders in an API-format graph (exported for tests). */
export function fillWorkflow(raw: string, vars: Record<string, string | number | object | undefined>): Record<string, unknown> {
  const graph = JSON.parse(raw);
  const missing = new Set<string>();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const whole = v.match(/^\{\{(\w+)\}\}$/);
      if (whole) {
        const val = vars[whole[1]];
        if (val === undefined) missing.add(whole[1]);
        return val;
      }
      return v.replace(/\{\{(\w+)\}\}/g, (_, k) => {
        const val = vars[k];
        if (val === undefined || typeof val === "object") missing.add(k);
        return String(val ?? "");
      });
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const filled = walk(graph) as Record<string, unknown>;
  if (missing.size) throw new Error(`Comfy workflow needs: ${[...missing].join(", ")}`);
  return filled;
}

async function uploadReference(ref: { bytes: Uint8Array; mime: string }): Promise<string> {
  const form = new FormData();
  const ext = ref.mime.includes("png") ? "png" : "jpg";
  form.append("file", new Blob([Buffer.from(ref.bytes)], { type: ref.mime }), `ref.${ext}`);
  form.append("content_type", ref.mime);
  form.append("file_path", `snowbots-ref-${randomUUID()}.${ext}`);
  form.append("expires_in", "3600");
  const asset = await call<{ id: string }>("POST", "/api/v2/assets", { form });
  return asset.id;
}

export const comfyProvider: ImageProvider = {
  id: "comfy",
  maxReferences: 1,
  available: () => Boolean(process.env.COMFY_API_KEY),
  async generate(req: GenerateRequest, model: string): Promise<GenerateResult> {
    const raw = await loadWorkflow(model);
    const { width, height } = DIMENSIONS[req.aspectRatio];
    const seed = req.seed ?? Math.floor(Math.random() * 2_000_000_000);
    const needsRef = raw.includes("{{ref_image}}");
    const refAsset = needsRef && req.references[0] ? await uploadReference(req.references[0]) : undefined;

    const workflow = fillWorkflow(raw, {
      prompt: req.prompt,
      negative: COMFY_SAFETY_NEGATIVE,
      seed,
      width,
      height,
      checkpoint: process.env.COMFY_CHECKPOINT,
      lora: process.env.COMFY_LORA,
      ref_image: refAsset ? { __type: "core/ASSET", info: { id: refAsset } } : undefined,
    });

    const job = await call<Job>("POST", "/api/v2/jobs", { json: { workflow }, headers: { "Idempotency-Key": randomUUID() } });
    const deadline = Date.now() + Number(process.env.COMFY_TIMEOUT_MS ?? 240_000);
    let cur = job;
    while (!["succeeded", "canceled", "failed", "expired"].includes(cur.status)) {
      if (Date.now() > deadline) {
        await call("POST", `/api/v2/jobs/${job.id}/cancel`).catch(() => {});
        throw new Error(`Comfy job ${job.id} timed out`);
      }
      await sleep(2000);
      cur = await call<Job>("GET", `/api/v2/jobs/${job.id}`);
    }
    if (cur.status !== "succeeded") {
      const msg = typeof cur.error === "string" ? cur.error : `${cur.error?.code ?? ""} ${cur.error?.message ?? ""}`.trim();
      if (/content_blocked|moderat/i.test(msg)) throw new ContentModeratedError("Comfy Cloud content moderation blocked this output");
      throw new Error(`Comfy job ${cur.status}: ${msg || "no details"}`);
    }

    const out = cur.outputs?.find((o) => o.type === "image");
    if (!out) throw new Error("Comfy job produced no image output");
    // Signed URLs are fetched WITHOUT our API key (docs: never forward the key to the storage host).
    const fresh = out.url && (!out.url_expires_at || Date.parse(out.url_expires_at) > Date.now() + 30_000) ? out.url : (await call<{ url: string }>("GET", `/api/v2/assets/${out.id}`)).url;
    const img = await download(fresh);
    return { bytes: img.bytes, mime: img.mime, width, height, seed, model: `comfy/${model}`, providerRequestId: job.id };
  },
};
