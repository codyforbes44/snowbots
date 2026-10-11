import { appSecretOk, installManychatApp, installSchema } from "@/lib/channels/manychat-app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ManyChat App auth.request: called once when a creator installs the SnowBots app. Must answer 200 to succeed. */
export async function POST(req: Request) {
  if (!appSecretOk(req)) {
    console.warn("[manychat-app] rejected: missing/wrong X-SnowBots-App-Secret header");
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = installSchema.safeParse(raw);
  // Diagnostics without secrets: field names + which ones are unresolved "{{…}}" placeholders.
  console.info("[manychat-app] install", { keys: Object.keys(raw ?? {}), placeholders: Object.entries(raw ?? {}).filter(([, v]) => typeof v === "string" && /\{\{|\[\[/.test(v)).map(([k]) => k), ok: parsed.success, issues: parsed.success ? undefined : parsed.error.issues.map((i) => i.path.join(".")) });
  if (!parsed.success) return Response.json({ error: "Expected { app_token, page_id, connect_code }" }, { status: 400 });
  try {
    const r = await installManychatApp(parsed.data);
    console.info("[manychat-app] install result", r.status, r.status === 200 ? "" : r.body.error);
    return Response.json(r.body, { status: r.status });
  } catch (err) {
    console.error("[manychat-app] install failed", err);
    return Response.json({ error: "Install failed, please retry" }, { status: 500 });
  }
}
