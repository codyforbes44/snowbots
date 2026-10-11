import "server-only";
import {
  ContentModeratedError,
  DIMENSIONS,
  download,
  toDataUri,
  type GenerateRequest,
  type GenerateResult,
  type ImageProvider,
} from "./types";
import { falAvailable, falRun } from "./fal-client";

/**
 * fal.ai image generation (queue API, see fal-client.ts).
 * - Text-to-image uses `{model}`; with references we call `{model}/edit` with `image_urls`
 *   (fal's FLUX.2 naming convention). Override the suffix with FAL_EDIT_SUFFIX.
 * - Per-character LoRA: `fal-ai/flux-2/lora` (+ `/edit` with refs) and `loras: [{ path, scale }]`.
 */
const MAX_REFS = 6;
const MAX_REFS_LORA_EDIT = 4;

type FalImageOutput = {
  images?: { url: string; width?: number; height?: number }[];
  image?: { url: string; width?: number; height?: number };
  seed?: number;
  has_nsfw_concepts?: boolean[];
};

export const falProvider: ImageProvider = {
  id: "fal",
  maxReferences: MAX_REFS,
  available: falAvailable,

  async generate(req: GenerateRequest, model: string): Promise<GenerateResult> {
    const isLora = model.includes("/lora");
    const { width, height } = DIMENSIONS[req.aspectRatio];

    if (model.includes("kontext")) {
      // FLUX.1 Kontext [pro|max]: edits ONE source image; output keeps its framing.
      // Schema: https://fal.ai/models/fal-ai/flux-pro/kontext (prompt, image_url, seed, safety_tolerance "1"-"6").
      if (!req.references[0]) throw new Error("Kontext needs a source image");
      const { data: out, requestId } = await falRun<FalImageOutput>(model, {
        prompt: req.prompt,
        image_url: toDataUri(req.references[0]),
        seed: req.seed,
        num_images: 1,
        output_format: "jpeg",
        safety_tolerance: String(process.env.FAL_SAFETY_TOLERANCE ?? 2),
      });
      if (out.has_nsfw_concepts?.[0]) throw new ContentModeratedError("fal safety checker flagged output");
      const image = out.images?.[0] ?? out.image;
      if (!image?.url) throw new Error("fal returned no image");
      return { ...(await download(image.url)), width: image.width, height: image.height, seed: out.seed ?? req.seed, model, providerRequestId: requestId };
    }

    const maxRefs = isLora ? MAX_REFS_LORA_EDIT : MAX_REFS;
    const hasRefs = req.references.length > 0;
    const endpoint = hasRefs ? `${model}${process.env.FAL_EDIT_SUFFIX ?? "/edit"}` : model;

    const input: Record<string, unknown> = {
      prompt: req.prompt,
      image_size: { width, height },
      seed: req.seed,
      num_images: 1,
      output_format: "jpeg",
      enable_safety_checker: true,
    };
    if (hasRefs) input.image_urls = req.references.slice(0, maxRefs).map(toDataUri);
    if (isLora) {
      if (!req.lora) throw new Error("LoRA model selected but no LoRA supplied");
      input.loras = [{ path: req.lora.url, scale: req.lora.scale }];
      // The trigger token activates the trained identity; other providers never see it.
      input.prompt = `${req.lora.trigger}, ${req.prompt}`;
    }

    const { data: out, requestId } = await falRun<FalImageOutput>(endpoint, input);
    if (out.has_nsfw_concepts?.[0]) throw new ContentModeratedError("fal safety checker flagged output");
    const image = out.images?.[0] ?? out.image;
    if (!image?.url) throw new Error("fal returned no image");
    const img = await download(image.url);
    return {
      ...img,
      width: image.width ?? width,
      height: image.height ?? height,
      seed: out.seed ?? req.seed,
      model: endpoint,
      providerRequestId: requestId,
    };
  },
};

/**
 * 2x upscale (default SeedVR2 — ~$0.001/MP, preserves identity well). Override with MEDIA_UPSCALE_MODEL.
 * Returns null when fal isn't configured so callers can treat upscaling as best-effort.
 */
export async function falUpscale(bytes: Uint8Array, mime: string): Promise<{ bytes: Uint8Array; mime: string; width?: number; height?: number } | null> {
  if (!falAvailable()) return null;
  const model = process.env.MEDIA_UPSCALE_MODEL ?? "fal-ai/seedvr/upscale/image";
  const { data } = await falRun<FalImageOutput>(
    model,
    { image_url: toDataUri({ bytes, mime }), upscale_factor: 2, output_format: "jpg" },
    { timeoutMs: 120_000 },
  );
  const image = data.image ?? data.images?.[0];
  if (!image?.url) throw new Error("fal upscaler returned no image");
  return { ...(await download(image.url)), width: image.width, height: image.height };
}
