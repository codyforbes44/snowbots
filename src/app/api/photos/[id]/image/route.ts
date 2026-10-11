import { cookies } from "next/headers";
import { isMatureAsset, photoKeyForSignedLink, photoKeyForUser } from "@/lib/media/chat-photo";
import { isAgeVerified } from "@/lib/safety/age";
import { storage } from "@/lib/media/storage";
import { USER_COOKIE } from "@/lib/constants";
import { verifyAssetToken } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owner-only bytes for chat photos/edits/videos. `?variant=preview` serves the blurred paywall
 * preview; the full image is only served once the photo is unlocked (or was paid upfront).
 * `?t=<signed token>` authorizes DM channels (ManyChat/Meta fetch without our cookie).
 * Supports Range requests so <video> works in Safari.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  const variant = url.searchParams.get("variant") === "preview" ? "preview" : "full";
  const token = url.searchParams.get("t");

  let key: string | null;
  let shared = false;
  if (token) {
    if (!verifyAssetToken(token, id, variant)) return new Response("Link expired", { status: 403 });
    key = await photoKeyForSignedLink(id, variant);
    shared = true;
  } else {
    const uid = (await cookies()).get(USER_COOKIE)?.value;
    if (!uid) return new Response("Unauthorized", { status: 401 });
    key = await photoKeyForUser(id, uid, variant);
  }
  if (!key) return new Response(variant === "full" ? "Locked or not found" : "Not found", { status: variant === "full" ? 403 : 404 });
  if (await isMatureAsset(id)) {
    // Mature media: never via shareable links; owner must (still) be a verified adult.
    const uid = (await cookies()).get(USER_COOKIE)?.value;
    if (shared || !(await isAgeVerified(uid))) return new Response("Age verification required", { status: 403 });
  }

  const obj = await storage().get(key);
  if (!obj) return new Response("Not found", { status: 404 });

  const headers: Record<string, string> = {
    "Content-Type": obj.contentType,
    // Private to this browser; never cached by shared proxies/CDNs.
    "Cache-Control": shared ? "private, max-age=86400" : "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
  };
  const total = obj.body.byteLength;
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : total - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : total - 1;
    start = Math.max(0, start);
    end = Math.min(total - 1, end);
    if (start > end || start >= total) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
    }
    return new Response(obj.body.slice(start, end + 1) as BodyInit, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(obj.body as BodyInit, { headers: { ...headers, "Content-Length": String(total) } });
}
