import "server-only";
import type { ContentTier } from "@/lib/db/schema";
import { falAvailable, falResult, falStatus, falSubmit, FalHttpError } from "./fal-client";
import { ContentModeratedError, download, toDataUri, type ReferenceImage } from "./types";

/**
 * Image-to-video providers (playbook §3: always animate an approved still; never text-to-video a persona).
 * Video jobs take minutes, so the interface is submit → poll, like LoRA training:
 *   submit() returns an opaque handle (stored in media_assets.provider_request_id)
 *   check(handle) → pending | done (bytes) | failed
 */
export type VideoRequest = {
  prompt: string;
  /** The approved still to animate (start frame). */
  image: ReferenceImage;
  durationSec: 5 | 10;
  aspectRatio: string;
};

export type VideoCheck =
  | { state: "pending" }
  | { state: "done"; bytes: Uint8Array; mime: string }
  | { state: "failed"; error: string; moderated?: boolean };

export type VideoProviderId = "fal" | "xai" | "mock";

export interface VideoProvider {
  id: VideoProviderId;
  available(): boolean;
  submit(req: VideoRequest, model: string): Promise<string>;
  check(handle: string, model: string): Promise<VideoCheck>;
}

const MODERATION_RE = /moderat|content polic|safety|not allowed|violat|nsfw/i;
const NEGATIVE = "blurry, distorted face, extra limbs, morphing, identity change, low quality, text, watermark";

// ---------------------------------------------------------------------------
// fal (Kling image-to-video). Model IDs are env-overridable; check fal.ai/models for the newest version.
// ---------------------------------------------------------------------------
type FalVideoOut = { video?: { url: string; content_type?: string } };

const falVideo: VideoProvider = {
  id: "fal",
  available: falAvailable,
  async submit(req, model) {
    try {
      const sub = await falSubmit(model, {
        prompt: req.prompt,
        image_url: toDataUri(req.image),
        duration: String(req.durationSec),
        negative_prompt: NEGATIVE,
        generate_audio: false,
      });
      return JSON.stringify({ id: sub.request_id, status_url: sub.status_url, response_url: sub.response_url });
    } catch (err) {
      if (err instanceof FalHttpError && err.status === 422 && MODERATION_RE.test(err.message)) {
        throw new ContentModeratedError(`fal rejected the video request: ${err.message.slice(0, 200)}`);
      }
      throw err;
    }
  },
  async check(handle) {
    const h = JSON.parse(handle) as { status_url: string; response_url: string };
    let status;
    try {
      status = await falStatus(h.status_url);
    } catch (err) {
      return { state: "failed", error: err instanceof Error ? err.message : String(err) };
    }
    if (status !== "COMPLETED") return { state: "pending" };
    try {
      const out = await falResult<FalVideoOut>(h.response_url);
      if (!out.video?.url) return { state: "failed", error: "fal returned no video" };
      const dl = await download(out.video.url);
      return { state: "done", bytes: dl.bytes, mime: out.video.content_type ?? (dl.mime.startsWith("video/") ? dl.mime : "video/mp4") };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { state: "failed", error: msg, moderated: MODERATION_RE.test(msg) };
    }
  },
};

// ---------------------------------------------------------------------------
// xAI Grok Imagine video: POST /v1/videos/generations → { request_id }; GET /v1/videos/{id}
// ---------------------------------------------------------------------------
const XAI_BASE = () => process.env.XAI_API_BASE ?? "https://api.x.ai/v1";
const xaiHeaders = () => ({ Authorization: `Bearer ${process.env.XAI_API_KEY}`, "Content-Type": "application/json" });
// Verified live (2026-10): xAI video accepts 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 21:9, 5:2.
const XAI_ASPECTS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "5:2"]);
export const xaiAspect = (ar: string) => (XAI_ASPECTS.has(ar) ? ar : ({ "4:5": "3:4", "5:4": "4:3" } as Record<string, string>)[ar] ?? "1:1");

const xaiVideo: VideoProvider = {
  id: "xai",
  available: () => Boolean(process.env.XAI_API_KEY),
  async submit(req, model) {
    const res = await fetch(`${XAI_BASE()}/videos/generations`, {
      method: "POST",
      headers: xaiHeaders(),
      body: JSON.stringify({
        model,
        prompt: req.prompt,
        image_url: toDataUri(req.image),
        duration: req.durationSec,
        aspect_ratio: xaiAspect(req.aspectRatio),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const text = await res.text();
      if (res.status < 500 && MODERATION_RE.test(text)) throw new ContentModeratedError(`xAI rejected the video request: ${text.slice(0, 200)}`);
      throw new Error(`xAI video ${res.status}: ${text.slice(0, 300)}`);
    }
    const { request_id } = (await res.json()) as { request_id?: string };
    if (!request_id) throw new Error("xAI video returned no request_id");
    return JSON.stringify({ id: request_id });
  },
  async check(handle) {
    const { id } = JSON.parse(handle) as { id: string };
    const res = await fetch(`${XAI_BASE()}/videos/${encodeURIComponent(id)}`, { headers: xaiHeaders(), signal: AbortSignal.timeout(20_000) });
    if (res.status >= 500) return { state: "pending" };
    if (!res.ok) return { state: "failed", error: `xAI video status ${res.status}: ${(await res.text()).slice(0, 200)}` };
    const out = (await res.json()) as { status?: string; video?: { url?: string }; error?: string };
    if (out.status === "done" && out.video?.url) {
      const dl = await download(out.video.url);
      return { state: "done", bytes: dl.bytes, mime: dl.mime.startsWith("video/") ? dl.mime : "video/mp4" };
    }
    if (out.status === "failed" || out.status === "expired") {
      const error = out.error ?? `xAI video ${out.status}`;
      return { state: "failed", error, moderated: MODERATION_RE.test(error) };
    }
    return { state: "pending" };
  },
};

// ---------------------------------------------------------------------------
// Mock: "animates" by returning the still (the UI shows it as a poster with a mock badge).
// ---------------------------------------------------------------------------
const mockVideo: VideoProvider = {
  id: "mock",
  available: () => true,
  async submit(req) {
    return JSON.stringify({ id: `mock_${Date.now()}`, readyAt: Date.now() + Number(process.env.MOCK_VIDEO_MS ?? 1500), mime: req.image.mime });
  },
  async check(handle) {
    const { readyAt } = JSON.parse(handle) as { readyAt: number };
    if (Date.now() < readyAt) return { state: "pending" };
    // No bytes: the service stores the source still in place of a clip (dev only).
    return { state: "done", bytes: new Uint8Array(), mime: MOCK_VIDEO_MIME };
  },
};

export const MOCK_VIDEO_MIME = "application/x-snowbots-mock-video";

export const VIDEO_PROVIDERS: Record<VideoProviderId, VideoProvider> = { fal: falVideo, xai: xaiVideo, mock: mockVideo };

export type VideoChainEntry = { provider: VideoProviderId; model: string };

/**
 * Video routing: fal Kling (standard → pro for premium bots) with xAI Grok Imagine video as fallback.
 * Override with MEDIA_CHAIN_VIDEO="fal:fal-ai/kling-video/v3/pro/image-to-video,xai:grok-imagine-video".
 */
export function videoChain(tier: ContentTier, premium: boolean): VideoChainEntry[] {
  if (tier === "mature") throw new Error("Mature video pipeline is not available.");
  const raw = process.env.MEDIA_CHAIN_VIDEO;
  const configured: VideoChainEntry[] = raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [provider, ...rest] = s.split(":");
          return { provider: provider as VideoProviderId, model: rest.join(":") };
        })
        .filter((e) => e.provider in VIDEO_PROVIDERS && e.model)
    : [
        {
          provider: "fal",
          model: premium
            ? (process.env.FAL_VIDEO_MODEL_PREMIUM ?? "fal-ai/kling-video/v3/pro/image-to-video")
            : (process.env.FAL_VIDEO_MODEL ?? "fal-ai/kling-video/v3/standard/image-to-video"),
        },
        { provider: "xai", model: process.env.XAI_VIDEO_MODEL ?? "grok-imagine-video" },
      ];
  const live = configured.filter((e) => VIDEO_PROVIDERS[e.provider].available());
  return live.length ? live : [{ provider: "mock", model: "mock/video" }];
}
