import { ageProvider, completeAgeCheck } from "@/lib/safety/age";

export const runtime = "nodejs";

/** Vendor result webhook. The provider adapter must verify the vendor signature. */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider: id } = await params;
  const provider = ageProvider();
  if (!provider || provider.id !== id) return Response.json({ error: "Unknown provider" }, { status: 404 });
  const result = await provider.parseWebhook(req);
  if (!result) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await completeAgeCheck(provider.id, result);
  return Response.json({ ok: true });
}
