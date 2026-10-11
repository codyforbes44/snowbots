import "server-only";
import { sleep } from "./types";

/**
 * Minimal fal.ai REST client (queue + storage), shared by image generation, upscaling and LoRA training.
 *
 * Queue:   POST {QUEUE}/{endpoint} -> { request_id, status_url, response_url }
 *          GET status_url until COMPLETED -> GET response_url
 * Storage: POST {REST}/storage/upload/initiate?storage_type=fal-cdn-v3 { content_type, file_name }
 *          -> { upload_url, file_url }; PUT bytes to upload_url. (Same flow as @fal-ai/client.)
 */
const QUEUE = () => process.env.FAL_QUEUE_BASE ?? "https://queue.fal.run";
const REST = () => process.env.FAL_REST_BASE ?? "https://rest.fal.ai";

export const falAvailable = () => Boolean(process.env.FAL_KEY);
const headers = () => ({ Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" });

export type FalSubmit = { request_id: string; status_url: string; response_url: string };
export type FalStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

export async function falSubmit(endpoint: string, input: Record<string, unknown>, webhookUrl?: string): Promise<FalSubmit> {
  const url = new URL(`${QUEUE()}/${endpoint}`);
  if (webhookUrl) url.searchParams.set("fal_webhook", webhookUrl);
  const res = await fetch(url, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new FalHttpError("submit", res.status, await res.text());
  return (await res.json()) as FalSubmit;
}

export async function falStatus(statusUrl: string): Promise<FalStatus | "TRANSIENT"> {
  const res = await fetch(statusUrl, { headers: headers(), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    if (res.status >= 500) return "TRANSIENT";
    throw new FalHttpError("status", res.status, await res.text());
  }
  return ((await res.json()) as { status: FalStatus }).status;
}

export async function falResult<T>(responseUrl: string): Promise<T> {
  const res = await fetch(responseUrl, { headers: headers(), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new FalHttpError("result", res.status, await res.text());
  return (await res.json()) as T;
}

/** Submit + poll to completion (for jobs that finish in seconds/minutes). */
export async function falRun<T>(
  endpoint: string,
  input: Record<string, unknown>,
  { timeoutMs = 180_000, pollMs = 1000 } = {},
): Promise<{ data: T; requestId: string }> {
  const sub = await falSubmit(endpoint, input);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(pollMs);
    const status = await falStatus(sub.status_url);
    if (status === "COMPLETED") return { data: await falResult<T>(sub.response_url), requestId: sub.request_id };
  }
  throw new Error(`fal ${endpoint} timed out`);
}

/** Uploads bytes to fal's CDN and returns a URL fal workers can read (used for training archives). */
export async function falUpload(bytes: Uint8Array, contentType: string, fileName: string): Promise<string> {
  const init = await fetch(`${REST()}/storage/upload/initiate?storage_type=fal-cdn-v3`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ content_type: contentType, file_name: fileName }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!init.ok) throw new FalHttpError("upload-initiate", init.status, await init.text());
  const { upload_url, file_url } = (await init.json()) as { upload_url: string; file_url: string };
  const put = await fetch(upload_url, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes as BodyInit,
    signal: AbortSignal.timeout(120_000),
  });
  if (!put.ok) throw new FalHttpError("upload-put", put.status, await put.text());
  return file_url;
}

export class FalHttpError extends Error {
  constructor(
    public stage: string,
    public status: number,
    body: string,
  ) {
    super(`fal ${stage} ${status}: ${body.slice(0, 300)}`);
    this.name = "FalHttpError";
  }
}
