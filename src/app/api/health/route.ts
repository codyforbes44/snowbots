import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { rateLimitBackend } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness + DB check for uptime monitors. Never returns config values or secrets. */
export async function GET() {
  const started = Date.now();
  let db: "ok" | "error" = "ok";
  try {
    const conn = await getDb();
    await Promise.race([
      conn.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
    ]);
  } catch {
    db = "error";
  }
  const ok = db === "ok";
  return Response.json(
    {
      status: ok ? "ok" : "degraded",
      db,
      rateLimit: rateLimitBackend(),
      commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
      latencyMs: Date.now() - started,
      time: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
