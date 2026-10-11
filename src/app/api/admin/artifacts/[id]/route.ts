import { eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db";
import { storage } from "@/lib/media/storage";

export const runtime = "nodejs";

/** Admin-only: serves an imported build artifact (image or video). Supports HTTP Range for video seeking. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return new Response("Not found", { status: 404 });
  const { id } = await params;
  const db = await getDb();
  const [a] = await db.select().from(schema.buildArtifacts).where(eq(schema.buildArtifacts.id, id));
  if (!a) return new Response("Not found", { status: 404 });
  const obj = await storage().get(a.storageKey);
  if (!obj) return new Response("Not found", { status: 404 });

  const headers: Record<string, string> = {
    "Content-Type": a.mimeType,
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const total = obj.body.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
    if (start > end || start >= total) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
    return new Response(obj.body.slice(start, end + 1) as BodyInit, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(obj.body as BodyInit, { headers: { ...headers, "Content-Length": String(total) } });
}
