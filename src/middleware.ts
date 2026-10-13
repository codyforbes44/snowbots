import { NextResponse, type NextRequest } from "next/server";
import { USER_COOKIE } from "@/lib/constants";
import { LEGAL_PATHS } from "@/lib/legal";

/** Must match SESSION_COOKIE in lib/auth/session.ts (middleware can't import server-only modules). */
const SESSION_COOKIE = "sb_session";
/** Fan account pages, shared by every domain so magic links and cookies stay on the fan's host. */
const FAN_PATHS = ["/account", "/check-email"];

/**
 * - Issues an anonymous end-user ID cookie.
 * - Rewrites creator custom domains (e.g. chat.mybrand.com) to /d/<host>.
 * - Sends signed-out visitors of /dashboard and /admin to /login. This is only a fast path:
 *   layouts, pages and every server action re-validate the session (and role/ownership) in the DB.
 */
export function middleware(req: NextRequest) {
  const url = req.nextUrl;
  const host = (req.headers.get("host") ?? "").split(":")[0].toLowerCase();
  const appHosts = (process.env.APP_HOSTS ?? "localhost,127.0.0.1")
    .split(",")
    .map((h) => h.trim().toLowerCase());
  const isAppHost = appHosts.includes(host) || host.endsWith(".vercel.app");

  const gated = url.pathname.startsWith("/dashboard") || url.pathname.startsWith("/admin");
  if (gated && isAppHost && !req.cookies.get(SESSION_COOKIE)) {
    const login = url.clone();
    login.pathname = "/login";
    login.search = `?next=${encodeURIComponent(url.pathname + url.search)}`;
    return NextResponse.redirect(login);
  }

  let res: NextResponse;
  // Legal + fan account pages are shared by every domain (custom domains included), so never rewrite them.
  const isLegal =
    LEGAL_PATHS.includes(url.pathname) || FAN_PATHS.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`));
  if (!isAppHost && !isLegal && !url.pathname.startsWith("/api") && !url.pathname.startsWith("/d/")) {
    const rewritten = url.clone();
    rewritten.pathname = `/d/${host}${url.pathname === "/" ? "" : url.pathname}`;
    res = NextResponse.rewrite(rewritten);
  } else {
    res = NextResponse.next();
  }

  if (!req.cookies.get(USER_COOKIE) && url.pathname !== "/api/link") {
    res.cookies.set(USER_COOKIE, `usr_${crypto.randomUUID().replace(/-/g, "")}`, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 365,
      path: "/",
    });
  }
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|webp|ico)$).*)"],
};
