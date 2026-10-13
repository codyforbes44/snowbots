import { cookies } from "next/headers";
import { attestationRequired, isAttested } from "@/lib/safety/attestation";
import { USER_COOKIE } from "@/lib/constants";
import { rateLimit } from "@/lib/rate-limit";
import { startAgeCheck } from "@/lib/safety/age";

export const runtime = "nodejs";

/** Form POST from the age gate → 303 to the vendor (or the dev simulator). */
export async function POST(req: Request) {
  const uid = (await cookies()).get(USER_COOKIE)?.value;
  if (!uid) return Response.json({ error: "Missing session" }, { status: 401 });
  if (!(await isAttested(uid))) return attestationRequired();
  if (!(await rateLimit(`age:${uid}`, { limit: 5, windowMs: 10 * 60_000 }))) return Response.json({ error: "Too many attempts" }, { status: 429 });

  const form = await req.formData().catch(() => null);
  const origin = new URL(req.url).origin;
  const res = await startAgeCheck({ endUserId: uid, returnPath: String(form?.get("returnPath") ?? "/"), origin });
  if (!res.ok) return Response.json({ error: res.error }, { status: 503 });
  return Response.redirect(new URL(res.redirectUrl, origin), 303);
}
