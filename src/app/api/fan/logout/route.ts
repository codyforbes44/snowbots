import { logoutFan } from "@/lib/fan/accounts";
import { sameOrigin, seeOther } from "@/lib/fan/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  await logoutFan();
  return seeOther("/account?signedOut=1");
}
