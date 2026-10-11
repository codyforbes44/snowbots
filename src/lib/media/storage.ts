import "server-only";
import path from "node:path";
import fs from "node:fs/promises";
import { AwsClient } from "aws4fetch";

/**
 * Object storage for generated media.
 * - Cloudflare R2 (S3-compatible) when R2_* env vars are set — zero egress fees.
 * - Local filesystem (./.data/media) otherwise, served via /api/media/[...key].
 *
 * Provider result URLs (BFL, fal) are short-lived signed URLs, so every output is
 * copied here immediately after generation.
 */
export interface Storage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
  publicUrl(key: string): string;
}

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
};

class LocalStorage implements Storage {
  constructor(private root = path.resolve(process.env.MEDIA_DIR ?? "./.data/media")) {}

  private resolve(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error("Invalid storage key");
    return full;
  }

  async put(key: string, body: Uint8Array) {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
  }

  async get(key: string) {
    try {
      const full = this.resolve(key);
      const body = new Uint8Array(await fs.readFile(full));
      return { body, contentType: MIME_BY_EXT[path.extname(full).toLowerCase()] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }

  publicUrl(key: string) {
    return `/api/media/${key}`;
  }
}

class R2Storage implements Storage {
  private client: AwsClient;
  private endpoint: string;

  constructor() {
    this.client = new AwsClient({
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      service: "s3",
      region: "auto",
    });
    this.endpoint = `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${process.env.R2_BUCKET}`;
  }

  async put(key: string, body: Uint8Array, contentType: string) {
    const res = await this.client.fetch(`${this.endpoint}/${key}`, {
      method: "PUT",
      body: body as BodyInit,
      headers: { "Content-Type": contentType },
    });
    if (!res.ok) throw new Error(`R2 put failed: ${res.status}`);
  }

  async get(key: string) {
    const res = await this.client.fetch(`${this.endpoint}/${key}`);
    if (!res.ok) return null;
    return {
      body: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  publicUrl(key: string) {
    // Public bucket / custom domain (e.g. https://media.snowbots.ai). Falls back to proxy route.
    const base = process.env.R2_PUBLIC_BASE_URL;
    return base ? `${base.replace(/\/$/, "")}/${key}` : `/api/media/${key}`;
  }
}

/**
 * Vercel Blob, PRIVATE store. Blobs are never publicly readable: every read goes
 * through our own routes (/api/media, /api/photos/[id]/image), which enforce the
 * paywall + Mature gating. Auth: OIDC (BLOB_STORE_ID + VERCEL_OIDC_TOKEN) on Vercel,
 * else BLOB_READ_WRITE_TOKEN — resolved by the SDK.
 */
class BlobStorage implements Storage {
  async put(key: string, body: Uint8Array, contentType: string) {
    const { put } = await import("@vercel/blob");
    // Keys are content-addressed by asset ID, so a retry rewriting the same key is safe.
    await put(key, Buffer.from(body), {
      access: "private",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
  }

  async get(key: string) {
    const { get } = await import("@vercel/blob");
    try {
      const res = await get(key, { access: "private" });
      if (!res || res.statusCode !== 200 || !res.stream) return null;
      const body = new Uint8Array(await new Response(res.stream).arrayBuffer());
      return { body, contentType: res.blob.contentType || "application/octet-stream" };
    } catch (err) {
      if ((err as Error)?.name === "BlobNotFoundError") return null;
      throw err;
    }
  }

  publicUrl(key: string) {
    return `/api/media/${key}`;
  }
}

export type StorageBackend = "r2" | "blob" | "local";

/**
 * MEDIA_STORAGE=r2|blob|local forces a backend. Default (auto): R2 if configured,
 * else Vercel Blob when running on Vercel with Blob credentials, else local disk.
 * Local dev stays on disk even if `vercel env pull` brought down a Blob token.
 */
export function storageBackend(env: Record<string, string | undefined> = process.env): StorageBackend {
  const forced = env.MEDIA_STORAGE?.toLowerCase();
  if (forced === "r2" || forced === "blob" || forced === "local") return forced;
  if (env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_BUCKET) return "r2";
  if (env.VERCEL && (env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN)) return "blob";
  return "local";
}

let instance: Storage | null = null;
export function storage(): Storage {
  if (!instance) {
    const backend = storageBackend();
    if (backend === "r2") instance = new R2Storage();
    else if (backend === "blob") instance = new BlobStorage();
    else if (process.env.VERCEL && !process.env.MEDIA_DIR) {
      console.warn("[storage] No durable storage on Vercel: using /tmp (media disappears between instances). Connect a Vercel Blob store or configure R2_*.");
      instance = new LocalStorage("/tmp/snowbots-media");
    } else instance = new LocalStorage();
  }
  return instance;
}

export function extForMime(mime: string) {
  return mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : mime.includes("svg") ? "svg" : "jpg";
}
