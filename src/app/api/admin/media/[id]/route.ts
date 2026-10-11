import { eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db";
import { storage } from "@/lib/media/storage";

export const runtime = "nodejs";

/**
 * Admin-only media viewer: serves any asset (including private chat photos and the unblurred
 * original of locked photos). `?preview=1` serves the blurred variant instead.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return new Response("Not found", { status: 404 });
  const { id } = await params;
  const db = await getDb();
  const [a] = await db
    .select({ storageKey: schema.mediaAssets.storageKey, previewKey: schema.mediaAssets.previewKey, mimeType: schema.mediaAssets.mimeType })
    .from(schema.mediaAssets)
    .where(eq(schema.mediaAssets.id, id));
  const key = new URL(req.url).searchParams.get("preview") ? a?.previewKey : a?.storageKey;
  if (!key) return new Response("Not found", { status: 404 });
  const obj = await storage().get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  return new Response(obj.body as BodyInit, {
    headers: {
      "Content-Type": obj.contentType || a?.mimeType || "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; sandbox",
    },
  });
}
