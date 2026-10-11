import { timingSafeEqual } from "node:crypto";
import { signImport } from "@/lib/admin/import-sig";
import { eq } from "drizzle-orm";
import { audit } from "@/lib/auth/accounts";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/ids";
import { storage } from "@/lib/media/storage";

export const runtime = "nodejs";

/**
 * Machine-to-machine import of build artifacts (scripts/import-build-media.ts).
 * Disabled (404) unless BUILD_IMPORT_SECRET is set. Each request is signed:
 *   x-sb-ts:   unix seconds (±5 min)
 *   x-sb-meta: base64url(JSON meta)
 *   x-sb-sig:  hex HMAC-SHA256(secret, `${ts}\n${meta}\n${sha256hex(body)}`)
 * Body = file bytes (≤ ~4 MB, Vercel's request limit), or empty when the script already uploaded
 * a larger file straight to storage (meta.storageKey, must be under build-artifacts/).
 * `x-sb-check: 1` only reports whether sourceKey was already imported.
 */
type Meta = {
  sourceKey: string;
  source: string;
  label?: string;
  mimeType: string;
  width?: number;
  height?: number;
  producedAt?: string;
  storageKey?: string;
  meta?: Record<string, unknown>;
};

const ALLOWED_MIME = /^(image\/(jpeg|png|webp|svg\+xml)|video\/mp4)$/;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/svg+xml": "svg", "video/mp4": "mp4" };
const MAX_BYTES = 4_400_000;

export async function POST(req: Request) {
  const secret = process.env.BUILD_IMPORT_SECRET;
  if (!secret || secret.length < 32) return new Response("Not found", { status: 404 });

  const ts = req.headers.get("x-sb-ts") ?? "";
  const metaB64 = req.headers.get("x-sb-meta") ?? "";
  const sig = req.headers.get("x-sb-sig") ?? "";
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return Response.json({ error: "stale or missing timestamp" }, { status: 401 });

  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength > MAX_BYTES) return Response.json({ error: "too large; upload directly to storage and send storageKey" }, { status: 413 });
  const expected = Buffer.from(signImport(secret, ts, metaB64, body), "hex");
  const got = Buffer.from(/^[0-9a-f]{64}$/.test(sig) ? sig : "", "hex");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return Response.json({ error: "bad signature" }, { status: 401 });

  let meta: Meta;
  try {
    meta = JSON.parse(Buffer.from(metaB64, "base64url").toString("utf8"));
  } catch {
    return Response.json({ error: "bad meta" }, { status: 400 });
  }
  if (!meta?.sourceKey || !meta.source || !ALLOWED_MIME.test(meta.mimeType ?? "")) return Response.json({ error: "invalid meta" }, { status: 400 });

  const db = await getDb();
  const [existing] = await db.select({ id: schema.buildArtifacts.id }).from(schema.buildArtifacts).where(eq(schema.buildArtifacts.sourceKey, meta.sourceKey));
  if (existing) return Response.json({ id: existing.id, skipped: true });
  if (req.headers.get("x-sb-check") === "1") return Response.json({ exists: false });

  const id = newId("art");
  let storageKey: string;
  let bytes = body.byteLength;
  if (body.byteLength === 0) {
    if (!meta.storageKey?.startsWith("build-artifacts/") || meta.storageKey.includes("..")) return Response.json({ error: "empty body needs a build-artifacts/ storageKey" }, { status: 400 });
    const obj = await storage().get(meta.storageKey);
    if (!obj) return Response.json({ error: "storageKey not found in storage" }, { status: 400 });
    storageKey = meta.storageKey;
    bytes = obj.body.byteLength;
  } else {
    storageKey = `build-artifacts/${id}.${EXT[meta.mimeType]}`;
    await storage().put(storageKey, body, meta.mimeType);
  }

  await db.insert(schema.buildArtifacts).values({
    id,
    sourceKey: meta.sourceKey.slice(0, 500),
    source: meta.source.slice(0, 120),
    label: (meta.label ?? "").slice(0, 300),
    storageKey,
    mimeType: meta.mimeType,
    bytes,
    width: meta.width ?? null,
    height: meta.height ?? null,
    meta: meta.meta ?? {},
    producedAt: meta.producedAt ? new Date(meta.producedAt) : null,
  }).onConflictDoNothing();
  await audit(null, "system.artifact_imported", { type: "artifact", id }, { sourceKey: meta.sourceKey });
  return Response.json({ id, imported: true });
}
