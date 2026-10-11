import { storage } from "@/lib/media/storage";

export const runtime = "nodejs";

/** Serves locally-stored media (dev / no public R2 domain). Keys are content-addressed by asset ID → immutable. */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key } = await params;
  const path = key.join("/");
  if (!/^bots\/[\w-]+\/[\w-]+\/[\w-]+\.(jpg|jpeg|png|webp|svg)$/.test(path)) {
    return new Response("Not found", { status: 404 });
  }
  const obj = await storage().get(path);
  if (!obj) return new Response("Not found", { status: 404 });
  return new Response(obj.body as BodyInit, {
    headers: {
      "Content-Type": obj.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // SVG placeholders must never execute scripts.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
