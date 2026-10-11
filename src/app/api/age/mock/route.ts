import { cookies } from "next/headers";
import { USER_COOKIE } from "@/lib/constants";
import { ageProvider, completeAgeCheck, getAgeCheck, safeReturnPath } from "@/lib/safety/age";

export const runtime = "nodejs";

/** Dev simulator completion. Only works while the (non-production) mock provider is active. */
export async function POST(req: Request) {
  if (ageProvider()?.id !== "mock") return Response.json({ error: "Not available" }, { status: 404 });
  const uid = (await cookies()).get(USER_COOKIE)?.value;
  const form = await req.formData();
  const check = await getAgeCheck(String(form.get("check") ?? ""));
  if (!check || check.endUserId !== uid) return Response.json({ error: "Unknown check" }, { status: 404 });
  const outcome = form.get("outcome") === "verified" ? "verified" : "failed";
  await completeAgeCheck("mock", { checkId: check.id, outcome, method: "dev_mock" });
  return Response.redirect(new URL(safeReturnPath(check.returnPath), new URL(req.url).origin), 303);
}
