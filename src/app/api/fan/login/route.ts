import { requestFanLogin } from "@/lib/fan/accounts";
import { requestHost, requestIp, sameOrigin } from "@/lib/fan/http";

export const runtime = "nodejs";

/** Request a magic sign-in link. JSON {email, returnPath} → always the same answer for valid emails. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ ok: false, error: "Bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { email?: unknown; returnPath?: unknown } | null;
  const result = await requestFanLogin({
    email: String(body?.email ?? ""),
    returnPath: typeof body?.returnPath === "string" ? body.returnPath : undefined,
    host: requestHost(req),
    ip: requestIp(req),
  });
  if (!result.ok) return Response.json({ ok: false, error: result.error }, { status: result.status ?? 400 });
  return Response.json({ ok: true, message: result.message });
}
