import { getFanContext, loginRequired } from "@/lib/fan/accounts";
import { attestationRequired, isAttested } from "@/lib/safety/attestation";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { unlockPhoto } from "@/lib/media/chat-photo";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/** Spend credits to reveal a blurred photo. Idempotent: unlocking twice never charges twice. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const fan = await getFanContext();
  const uid = fan.endUserId;
  if (!uid) return Response.json({ ok: false, reason: "unauthorized" }, { status: 401 });
  if (!(await isAttested(uid))) return attestationRequired();
  if (!fan.loggedIn) return loginRequired("Sign in with your email to unlock photos.");
  if (!(await rateLimit(`unlock:${uid}`, { limit: 20, windowMs: 60_000 }))) {
    return Response.json({ ok: false, reason: "rate_limited" }, { status: 429 });
  }

  const db = await getDb();
  const [asset] = await db.select({ botId: schema.mediaAssets.botId }).from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id));
  if (!asset) return Response.json({ ok: false, reason: "not_found" }, { status: 404 });
  const [bot] = await db.select({ photoPricing: schema.bots.photoPricing }).from(schema.bots).where(eq(schema.bots.id, asset.botId));

  const result = await unlockPhoto(id, uid, { photoPricing: bot?.photoPricing ?? { mode: "pay_per_photo" } });
  const status = result.ok ? 200 : result.reason === "not_found" ? 404 : result.reason === "insufficient_credits" ? 402 : 409;
  return Response.json(result, { status });
}
