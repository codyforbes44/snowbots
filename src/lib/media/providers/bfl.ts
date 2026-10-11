import "server-only";
import {
  ContentModeratedError,
  DIMENSIONS,
  download,
  sleep,
  toBase64,
  type GenerateRequest,
  type GenerateResult,
  type ImageProvider,
} from "./types";

/**
 * Black Forest Labs (first-party FLUX.2).
 * Docs: https://docs.bfl.ai — models: flux-2-max | flux-2-pro | flux-2-flex | flux-2-klein-9b | flux-2-klein-4b
 * Flow: POST /v1/{model} -> { id, polling_url, cost } -> GET polling_url until status "Ready" -> result.sample (signed, short-lived).
 * Up to 8 reference images via input_image, input_image_2 ... input_image_8.
 */
const BASE = process.env.BFL_API_BASE ?? "https://api.bfl.ai/v1";
const POLL_INTERVAL_MS = 1200;
const TIMEOUT_MS = 180_000;

type SubmitResponse = { id: string; polling_url: string; cost?: number };
type PollResponse = {
  status: "Ready" | "Pending" | "Request Moderated" | "Content Moderated" | "Error" | "Failed" | "Task not found" | string;
  result?: { sample?: string; seed?: number };
  details?: unknown;
};

export const bflProvider: ImageProvider = {
  id: "bfl",
  maxReferences: 8,
  available: () => Boolean(process.env.BFL_API_KEY),

  async generate(req: GenerateRequest, model: string): Promise<GenerateResult> {
    const key = process.env.BFL_API_KEY!;
    const { width, height } = DIMENSIONS[req.aspectRatio];
    const kontext = model.includes("kontext");

    let body: Record<string, unknown>;
    if (kontext) {
      // FLUX.1 Kontext edits ONE image (the photo being edited). No size/aspect params, so the
      // output keeps the source framing. Docs: POST /v1/flux-kontext-pro | flux-kontext-max.
      if (!req.references[0]) throw new Error("Kontext needs a source image");
      body = {
        prompt: req.prompt,
        input_image: toBase64(req.references[0].bytes),
        seed: req.seed,
        output_format: "jpeg",
        safety_tolerance: Number(process.env.BFL_SAFETY_TOLERANCE ?? 2),
        prompt_upsampling: false,
      };
    } else {
      body = {
        prompt: req.prompt,
        width,
        height,
        seed: req.seed,
        output_format: "jpeg",
        // 0 = strictest, 5 = most permissive. Standard tier stays conservative.
        safety_tolerance: Number(process.env.BFL_SAFETY_TOLERANCE ?? 2),
        // Our Art Director already writes detailed prompts; upsampling can drift identity descriptors.
        disable_pup: true,
      };
      req.references.slice(0, 8).forEach((ref, i) => {
        body[i === 0 ? "input_image" : `input_image_${i + 1}`] = toBase64(ref.bytes);
      });
    }

    const submit = await fetch(`${BASE}/${model}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "application/json", "x-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!submit.ok) {
      const text = await submit.text().catch(() => "");
      throw new Error(`BFL submit ${submit.status}: ${text.slice(0, 300)}`);
    }
    const { id, polling_url, cost } = (await submit.json()) as SubmitResponse;

    const started = Date.now();
    while (Date.now() - started < TIMEOUT_MS) {
      await sleep(POLL_INTERVAL_MS);
      const poll = await fetch(polling_url, { headers: { accept: "application/json", "x-key": key } });
      if (!poll.ok) {
        if (poll.status >= 500) continue; // transient
        throw new Error(`BFL poll ${poll.status}`);
      }
      const data = (await poll.json()) as PollResponse;
      if (data.status === "Ready" && data.result?.sample) {
        const img = await download(data.result.sample);
        return {
          ...img,
          width: kontext ? undefined : width,
          height: kontext ? undefined : height,
          seed: data.result.seed ?? req.seed,
          model,
          providerRequestId: id,
          costCredits: cost,
        };
      }
      if (data.status === "Request Moderated" || data.status === "Content Moderated") {
        throw new ContentModeratedError(`BFL: ${data.status}`);
      }
      if (["Error", "Failed", "Task not found"].includes(data.status)) {
        throw new Error(`BFL task ${data.status}: ${JSON.stringify(data.details ?? {}).slice(0, 300)}`);
      }
    }
    throw new Error("BFL generation timed out");
  },
};
