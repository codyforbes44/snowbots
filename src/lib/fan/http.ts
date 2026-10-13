import "server-only";

/** Request host as the browser sent it (validated later against the allowlist before use in links). */
export const requestHost = (req: Request) => (req.headers.get("host") ?? new URL(req.url).host).toLowerCase();
export const requestIp = (req: Request) =>
  req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

/** Same-origin check for cookie-authenticated POSTs (CSRF defence on top of sameSite=lax). */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients / old browsers; cookies are sameSite=lax anyway
  try {
    return new URL(origin).host.toLowerCase() === requestHost(req);
  } catch {
    return false;
  }
}

/** Relative redirect so the browser stays on whatever (trusted) host it's on. */
export const seeOther = (path: string) => new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });
