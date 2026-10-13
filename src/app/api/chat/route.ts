import { consumeAnonMessage, getFanContext, loginRequired } from "@/lib/fan/accounts";
import { attestationRequired, isAttested } from "@/lib/safety/attestation";
import { after } from "next/server";
import { createDataStreamResponse, formatDataStreamPart, streamText } from "ai";
import { z } from "zod";
import { getBotById } from "@/lib/services/bots";
import { rateLimit } from "@/lib/rate-limit";
import { finishTurn, prepareTurn, type TurnInput } from "@/lib/chat/engine";

export const runtime = "nodejs";
export const maxDuration = 60;

const bodySchema = z.object({
  botId: z.string().min(1),
  message: z.string().trim().min(1).max(4000),
});

/** Streams a single static assistant message (used for blocks / errors). */
function staticReply(text: string, status = 200) {
  return createDataStreamResponse({
    status,
    execute: (stream) => {
      stream.write(formatDataStreamPart("text", text));
      stream.write(
        formatDataStreamPart("finish_message", { finishReason: "stop", usage: { promptTokens: 0, completionTokens: 0 } }),
      );
    },
  });
}

export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { botId, message } = parsed.data;

  const fan = await getFanContext();
  const endUserId = fan.endUserId;
  if (!endUserId) return Response.json({ error: "Missing session" }, { status: 401 });

  if (!(await rateLimit(`chat:${endUserId}`, { limit: 20, windowMs: 60_000 }))) {
    return staticReply("Whoa, slow down a little! ❄️ Give me a moment to catch up.", 429);
  }

  const bot = await getBotById(botId);
  if (!bot || !bot.published) return Response.json({ error: "Bot not found" }, { status: 404 });
  if (!(await isAttested(endUserId))) return attestationRequired();
  // Login wall: signed-out fans get FAN_ANON_MESSAGE_LIMIT free messages per device.
  if (!fan.loggedIn && !(await consumeAnonMessage(endUserId))) return loginRequired();

  const input: TurnInput = { bot, endUserId, message, channel: "web" };
  const turn = await prepareTurn(input);
  if (turn.kind === "static") return staticReply(turn.reply, turn.status);

  const result = streamText({
    model: turn.model,
    system: turn.system,
    temperature: turn.temperature,
    maxTokens: 600,
    tools: turn.tools,
    maxSteps: turn.maxSteps,
    messages: turn.messages,
    onError: ({ error }) => console.error("[chat] stream error", error),
  });

  // Post-response work runs after the stream completes, off the hot path.
  after(async () => finishTurn(input, turn, await result.steps));

  return result.toDataStreamResponse({
    getErrorMessage: () => "Something went wrong generating a reply.",
  });
}
