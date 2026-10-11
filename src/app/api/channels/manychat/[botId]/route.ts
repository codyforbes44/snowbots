import { handleManychatMessage, loadManychatBot, manychatInboundSchema, dynamicBlock } from "@/lib/channels/manychat";
import { safeEqual } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * ManyChat External Request / Dynamic Block endpoint for one bot.
 * Auth: `Authorization: Bearer <secret>` (shown on the bot's Growth page).
 * Always answers 200 with Dynamic Block JSON on handled errors so the ManyChat flow never dead-ends.
 */
export async function POST(req: Request, { params }: { params: Promise<{ botId: string }> }) {
  const { botId } = await params;
  const loaded = await loadManychatBot(botId);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!loaded || !loaded.integration.secret || !token || !safeEqual(token, loaded.integration.secret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { bot, integration } = loaded;
  const contentType = integration.config.contentType;
  if (!integration.enabled || !bot.published) {
    return Response.json(dynamicBlock(contentType, [{ type: "text", text: "I'm taking a little break right now — back soon! ❄️" }]));
  }
  if (bot.contentTier === "mature") {
    // Meta/ManyChat channels are SFW-only; Mature bots stay on the age-gated web app.
    return Response.json({ error: "Mature bots can't be connected to DM channels" }, { status: 403 });
  }

  const parsed = manychatInboundSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Expected { subscriber_id, text }" }, { status: 400 });

  try {
    return Response.json(await handleManychatMessage(bot, parsed.data, contentType));
  } catch (err) {
    console.error("[manychat] inbound failed", err);
    return Response.json(dynamicBlock(parsed.data.channel ?? contentType, [{ type: "text", text: "Sorry, I zoned out for a sec 😅 say that again?" }]));
  }
}
