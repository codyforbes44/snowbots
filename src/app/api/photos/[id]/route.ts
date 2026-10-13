import { getFanId } from "@/lib/fan/accounts";
import { getPhotoForUser } from "@/lib/media/chat-photo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner-only status of a chat photo (polled by the chat UI until it settles). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const uid = await getFanId();
  if (!uid) return Response.json({ error: "Missing session" }, { status: 401 });

  const photo = await getPhotoForUser(id, uid);
  if (!photo) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(photo, { headers: { "Cache-Control": "no-store" } });
}
