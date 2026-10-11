import { appSecretOk, handleManychatAppReply, replySchema } from "@/lib/channels/manychat-app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** ManyChat App action "Reply as my SnowBots character". Replies are delivered asynchronously via sendContent. */
export async function POST(req: Request) {
  if (!appSecretOk(req)) {
    console.warn("[manychat-app] rejected: missing/wrong X-SnowBots-App-Secret header");
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = replySchema.safeParse(raw);
  // Diagnostics without secrets: field names + which ones are unresolved "{{…}}" placeholders.
  console.info("[manychat-app] reply", { headers: { appToken: Boolean(req.headers.get("x-app-token")) && !/\{\{/.test(req.headers.get("x-app-token") ?? ""), connect: Boolean(req.headers.get("x-snowbots-connect")) && !/\[\[/.test(req.headers.get("x-snowbots-connect") ?? "") }, keys: Object.keys(raw ?? {}), placeholders: Object.entries(raw ?? {}).filter(([, v]) => typeof v === "string" && /\{\{|\[\[/.test(v)).map(([k]) => k), ok: parsed.success, issues: parsed.success ? undefined : parsed.error.issues.map((i) => i.path.join(".")) });
  if (!parsed.success) return Response.json({ error: "Expected { page_id, subscriber_id, text }" }, { status: 400 });
  try {
    const r = await handleManychatAppReply(parsed.data, req.headers.get("x-app-token"), req.headers.get("x-snowbots-connect"));
    console.info("[manychat-app] reply result", r.status, r.status === 200 ? "" : r.body.error);
    return Response.json(r.body, { status: r.status });
  } catch (err) {
    console.error("[manychat-app] reply failed", err);
    return Response.json({ error: "Reply failed" }, { status: 500 });
  }
}
