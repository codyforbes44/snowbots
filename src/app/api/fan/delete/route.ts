import { cookies } from "next/headers";
import { USER_COOKIE } from "@/lib/constants";
import { deleteFanAccount, getFanContext, logoutFan } from "@/lib/fan/accounts";
import { sameOrigin, seeOther } from "@/lib/fan/http";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * Account deletion request (Privacy Policy §Your rights). Requires a signed-in fan and typing
 * DELETE. Runs immediately: personal data is deleted, the credit ledger is anonymized.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const fan = await getFanContext();
  if (!fan.loggedIn) return seeOther("/account");
  if (!(await rateLimit(`fandelete:${fan.accountId}`, { limit: 5, windowMs: 3600_000 }))) return seeOther("/account?error=rate");
  const form = await req.formData().catch(() => null);
  if (String(form?.get("confirm") ?? "").trim().toUpperCase() !== "DELETE") return seeOther("/account?error=confirm");
  await deleteFanAccount(fan.accountId);
  await logoutFan();
  // Fresh anonymous id for this browser (the old device id's data was deleted with the account).
  (await cookies()).set(USER_COOKIE, `usr_${crypto.randomUUID().replace(/-/g, "")}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return seeOther("/account?deleted=1");
}
