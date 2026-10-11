import "server-only";
import crypto from "node:crypto";

/**
 * App-level crypto helpers keyed by APP_SECRET:
 * - HMAC-signed, expiring tokens (media links for DMs, web deep links)
 * - AES-256-GCM sealing for per-creator third-party API keys stored in the DB
 */
let warned = false;
function appSecret(): Buffer {
  const s = process.env.APP_SECRET;
  if (!s) {
    if (process.env.NODE_ENV === "production") throw new Error("APP_SECRET must be set in production");
    if (!warned) {
      console.warn("[security] APP_SECRET not set; using an insecure dev secret");
      warned = true;
    }
  }
  return crypto.createHash("sha256").update(s ?? "snowbots-dev-secret-do-not-use-in-prod").digest();
}

const b64u = (b: Buffer) => b.toString("base64url");

export function hmac(payload: string): string {
  return b64u(crypto.createHmac("sha256", appSecret()).update(payload).digest());
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export const randomSecret = (bytes = 24) => b64u(crypto.randomBytes(bytes));

/** Compact signed token: base64url(json).sig — payload must include `exp` (unix seconds). */
export function signToken(payload: Record<string, unknown> & { exp: number }): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${hmac(body)}`;
}

export function verifyToken<T extends { exp: number }>(token: string | null | undefined): T | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || !safeEqual(sig, hmac(body))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as T;
    return payload.exp > Date.now() / 1000 ? payload : null;
  } catch {
    return null;
  }
}

/** Seals a secret for storage at rest (AES-256-GCM, random IV). */
export function seal(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", appSecret(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${b64u(iv)}.${b64u(cipher.getAuthTag())}.${b64u(enc)}`;
}

export function unseal(sealed: string | undefined | null): string | null {
  if (!sealed) return null;
  const [v, iv, tag, enc] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !enc) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", appSecret(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(enc, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Absolute URL for links that leave the app (DMs, social schedulers). */
export function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return `${base}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/** Signed, expiring URL for a private user asset (so ManyChat/Meta can fetch it without a cookie). */
export function signedAssetUrl(id: string, variant: "full" | "preview", ttlSec = 7 * 24 * 3600): string {
  const t = signToken({ a: id, v: variant, exp: Math.floor(Date.now() / 1000) + ttlSec });
  return absoluteUrl(`/api/photos/${id}/image?${variant === "preview" ? "variant=preview&" : ""}t=${t}`);
}

export function verifyAssetToken(token: string | null, id: string, variant: "full" | "preview"): boolean {
  const p = verifyToken<{ a: string; v: string; exp: number }>(token);
  return Boolean(p && p.a === id && p.v === variant);
}
