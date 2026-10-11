export type AspectRatio = "1:1" | "4:5" | "3:4" | "2:3" | "9:16";

/** FLUX-friendly dimensions (multiples of 16, ~1MP) per aspect ratio. */
export const DIMENSIONS: Record<AspectRatio, { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "4:5": { width: 896, height: 1120 },
  "3:4": { width: 864, height: 1152 },
  "2:3": { width: 832, height: 1248 },
  "9:16": { width: 768, height: 1360 },
};

export type ReferenceImage = { bytes: Uint8Array; mime: string };

export type GenerateRequest = {
  prompt: string;
  references: ReferenceImage[];
  aspectRatio: AspectRatio;
  seed?: number;
  /** Free-form label used by the mock provider and logs. */
  label?: string;
  /** Per-character LoRA (fal FLUX.2 [dev] LoRA endpoints only). */
  lora?: { url: string; scale: number; trigger: string };
};

export type GenerateResult = {
  bytes: Uint8Array;
  mime: string;
  width?: number;
  height?: number;
  seed?: number;
  model: string;
  providerRequestId?: string;
  costCredits?: number;
};

export type ProviderId = "bfl" | "fal" | "xai" | "comfy" | "mock";

export interface ImageProvider {
  id: ProviderId;
  /** Max reference images the provider accepts per request. */
  maxReferences: number;
  available(): boolean;
  generate(req: GenerateRequest, model: string): Promise<GenerateResult>;
}

/** Thrown when a provider's own safety system rejects a request. Never retried on another provider. */
export class ContentModeratedError extends Error {
  constructor(message = "Content moderated by provider") {
    super(message);
    this.name = "ContentModeratedError";
  }
}

export const toBase64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
export const toDataUri = (r: ReferenceImage) => `data:${r.mime};base64,${toBase64(r.bytes)}`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function download(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    mime: res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg",
  };
}
