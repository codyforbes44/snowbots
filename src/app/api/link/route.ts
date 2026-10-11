import { NextResponse } from "next/server";
import { getBotById } from "@/lib/services/bots";
import { verifyToken } from "@/lib/security";
import { USER_COOKIE } from "@/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Continue on web" deep link from a DM channel: signs this browser in as the DM user so memory,
 * XP and credits carry across channels, then opens the bot's chat page.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const payload = verifyToken<{ u: string; b: string; exp: number }>(url.searchParams.get("t"));
  if (!payload || !/^usr_[a-z0-9]+$/.test(payload.u)) return new Response("This link has expired.", { status: 410 });
  const bot = await getBotById(payload.b);
  if (!bot) return new Response("Not found", { status: 404 });

  const res = NextResponse.redirect(new URL(`/b/${bot.slug}`, url.origin));
  res.cookies.set(USER_COOKIE, payload.u, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
