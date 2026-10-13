import { getFanId } from "@/lib/fan/accounts";
import { getAgeCheck, safeReturnPath } from "@/lib/safety/age";

export const runtime = "nodejs";

/** Where vendors send the browser back. The outcome itself only arrives via the signed webhook. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const uid = await getFanId();
  const check = await getAgeCheck(url.searchParams.get("check") ?? "");
  const path = check && check.endUserId === uid ? safeReturnPath(check.returnPath) : "/";
  return Response.redirect(new URL(path, url.origin), 303);
}
