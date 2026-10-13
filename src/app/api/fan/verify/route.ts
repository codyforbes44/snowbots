import { verifyFanLogin } from "@/lib/fan/accounts";
import { requestHost, sameOrigin, seeOther } from "@/lib/fan/http";
import { safeNext } from "@/lib/auth/redirect";
import { rateLimit } from "@/lib/rate-limit";
import { requestIp } from "@/lib/fan/http";

export const runtime = "nodejs";

/** Form POST from /account/confirm: consumes the one-time token and signs this browser in. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const ip = requestIp(req);
  if (ip && !(await rateLimit(`fanverify:ip:${ip}`, { limit: 30, windowMs: 10 * 60_000 }))) return seeOther("/account?error=rate");
  const form = await req.formData().catch(() => null);
  const result = await verifyFanLogin(String(form?.get("token") ?? ""), { host: requestHost(req) });
  if (!result.ok) return seeOther("/account?error=link");
  return seeOther(safeNext(result.returnPath, "/account"));
}
