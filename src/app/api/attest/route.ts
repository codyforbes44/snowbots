import { cookies } from "next/headers";
import { USER_COOKIE } from "@/lib/constants";
import { rateLimit } from "@/lib/rate-limit";
import { safeNext } from "@/lib/auth/redirect";
import { recordAttestation } from "@/lib/safety/attestation";

export const runtime = "nodejs";

const goodbye = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>See you later</title>
<style>body{font-family:system-ui,sans-serif;background:#0b1220;color:#e5e7eb;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}main{max-width:26rem;padding:2rem;text-align:center}</style></head>
<body><main><h1>Thanks for being honest</h1><p>This chat is only for adults (18+). Please come back when you're old enough. Take care!</p></main></body></html>`;

/** Form POST from the 18+ gate: decision=yes records the attestation; anything else shows a polite exit. */
export async function POST(req: Request) {
  const uid = (await cookies()).get(USER_COOKIE)?.value;
  if (!uid) return Response.json({ error: "Missing session" }, { status: 401 });
  // Same-origin form posts only.
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return Response.json({ error: "Bad origin" }, { status: 403 });
  if (!(await rateLimit(`attest:${uid}`, { limit: 10, windowMs: 10 * 60_000 }))) return Response.json({ error: "Too many attempts" }, { status: 429 });

  const form = await req.formData().catch(() => null);
  const decision = String(form?.get("decision") ?? "");
  const agreed = form?.get("terms") === "on";
  if (decision !== "yes" || !agreed) {
    return new Response(goodbye, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  await recordAttestation(uid);
  const back = safeNext(String(form?.get("returnPath") ?? "/"), "/");
  return Response.redirect(new URL(back, req.url), 303);
}
