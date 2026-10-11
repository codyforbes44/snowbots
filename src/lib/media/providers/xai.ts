import "server-only";
import { ContentModeratedError, toDataUri, type GenerateRequest, type GenerateResult, type ImageProvider } from "./types";

/**
 * xAI Grok Imagine (OpenAI-style JSON API).
 * - No references: POST /v1/images/generations
 * - With references: POST /v1/images/edits (up to 5 source images; JSON only, no multipart)
 * Always requests `b64_json` so we never depend on short-lived result URLs.
 *
 * Role in SnowBots: last-resort fallback for chat photos/edits (identity via reference images)
 * and an "alternate aesthetic" option. The canonical identity pipeline stays on FLUX.
 */
const BASE = () => process.env.XAI_API_BASE ?? "https://api.x.ai/v1";
const MAX_REFS = 5;
const ASPECTS: Record<GenerateRequest["aspectRatio"], string> = {
  "1:1": "1:1",
  "4:5": "4:5",
  "3:4": "3:4",
  "2:3": "2:3",
  "9:16": "9:16",
};

type XaiImageResponse = { data?: { b64_json?: string; url?: string; mime_type?: string }[] };

export const xaiProvider: ImageProvider = {
  id: "xai",
  maxReferences: MAX_REFS,
  available: () => Boolean(process.env.XAI_API_KEY),

  async generate(req: GenerateRequest, model: string): Promise<GenerateResult> {
    const refs = req.references.slice(0, MAX_REFS).map((r) => ({ type: "image_url", url: toDataUri(r) }));
    const isEdit = refs.length > 0;
    const body: Record<string, unknown> = {
      model,
      prompt: req.prompt,
      n: 1,
      response_format: "b64_json",
      aspect_ratio: ASPECTS[req.aspectRatio],
    };
    if (refs.length === 1) body.image = refs[0];
    else if (refs.length > 1) body.images = refs;

    const res = await fetch(`${BASE()}/images/${isEdit ? "edits" : "generations"}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.XAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const text = await res.text();
      // xAI reports policy rejections as 4xx with a moderation message: never fall back after that.
      if (res.status < 500 && /moderat|content polic|safety|not allowed|violat/i.test(text)) {
        throw new ContentModeratedError(`xAI rejected the request: ${text.slice(0, 200)}`);
      }
      throw new Error(`xAI ${res.status}: ${text.slice(0, 300)}`);
    }
    const out = (await res.json()) as XaiImageResponse;
    const item = out.data?.[0];
    if (item?.b64_json) {
      return {
        bytes: new Uint8Array(Buffer.from(item.b64_json, "base64")),
        mime: item.mime_type ?? "image/jpeg",
        model,
      };
    }
    if (item?.url) {
      const dl = await fetch(item.url, { signal: AbortSignal.timeout(60_000) });
      if (!dl.ok) throw new Error(`xAI download ${dl.status}`);
      return {
        bytes: new Uint8Array(await dl.arrayBuffer()),
        mime: dl.headers.get("content-type")?.split(";")[0] ?? "image/jpeg",
        model,
      };
    }
    throw new Error("xAI returned no image");
  },
};
