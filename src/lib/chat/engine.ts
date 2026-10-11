import "server-only";
import { tool, type CoreMessage, type LanguageModelV1 } from "ai";
import type { ChannelDelivery } from "@/lib/db/schema";
import type { BotWithVersion } from "@/lib/services/bots";
import { appendMessage, ensureEndUser, getHistory, getOrCreateConversation } from "@/lib/services/conversations";
import { extractAndStoreMemories, recallMemories } from "@/lib/services/memory";
import { recallKnowledge } from "@/lib/knowledge/store";
import { awardMessageXp, getRelationship } from "@/lib/services/gamification";
import { track } from "@/lib/services/analytics";
import { detectCrisis, moderate } from "@/lib/safety/moderation";
import { isAgeVerified, matureReadiness } from "@/lib/safety/age";
import { buildSystemPrompt } from "@/lib/ai/prompt";
import { resolveModel } from "@/lib/ai/router";
import { editArgsSchema, getActiveSheet, photoArgsSchema, requestChatPhoto, requestPhotoEdit } from "@/lib/media/chat-photo";
import { requestVideo, videoArgsSchema } from "@/lib/media/video";

/** Tools whose successful results attach a media asset to the assistant message. */
export const MEDIA_TOOLS = new Set(["send_photo", "edit_photo", "send_video"]);

export type TurnInput = {
  bot: BotWithVersion;
  endUserId: string;
  message: string;
  /** "web" streams in the browser; DM channels push media when it finishes rendering. */
  channel: "web" | "manychat";
  delivery?: ChannelDelivery;
};

export type PreparedTurn =
  | { kind: "static"; reply: string; status: number }
  | {
      kind: "llm";
      conversationId: string;
      model: LanguageModelV1;
      modelLabel: string;
      system: string;
      messages: CoreMessage[];
      temperature: number;
      tools: ReturnType<typeof buildTools> | undefined;
      maxSteps: number;
    };

/** Minimal shape of AI SDK step results we persist. */
export type TurnStep = { text: string; toolResults: { toolName: string; result: unknown }[] };

function buildTools(input: TurnInput) {
  const { bot, endUserId, delivery } = input;
  const safe =
    <A, R>(name: string, fn: (args: A) => Promise<R>) =>
    async (args: A) => {
      try {
        return await fn(args);
      } catch (err) {
        console.error(`[chat] ${name} failed`, err);
        return { ok: false as const, reason: "error" as const };
      }
    };
  return {
    send_photo: tool({
      description: "Send the user a NEW photo of yourself. Identity and art style are handled automatically.",
      parameters: photoArgsSchema,
      execute: safe("send_photo", (args) => requestChatPhoto({ bot, endUserId, args, delivery })),
    }),
    edit_photo: tool({
      description:
        "Change something in the LAST photo you sent (outfit, background, lighting, pose details) while keeping everything else the same.",
      parameters: editArgsSchema,
      execute: safe("edit_photo", (args) => requestPhotoEdit({ bot, endUserId, args, delivery })),
    }),
    send_video: tool({
      description:
        "Turn the LAST photo you sent into a short 5-second video clip (it animates that exact photo). Only when the user asks for a video/clip.",
      parameters: videoArgsSchema,
      execute: safe("send_video", (args) => requestVideo({ bot, endUserId, args, delivery })),
    }),
  };
}

/** Moderation → context assembly → system prompt → model + tools. Persists the user message. */
export async function prepareTurn(input: TurnInput): Promise<PreparedTurn> {
  const { bot, endUserId, message } = input;
  await ensureEndUser(endUserId);

  // 0. Mature tier: web only, fully configured, and the user must be age-verified (fails closed).
  if (bot.contentTier === "mature") {
    if (input.channel !== "web" || !matureReadiness().ready) {
      return { kind: "static", reply: "This character isn't available right now.", status: 403 };
    }
    if (!(await isAgeVerified(endUserId))) {
      return { kind: "static", reply: "This character is for verified adults only. Please complete age verification to continue.", status: 403 };
    }
  }
  const conversation = await getOrCreateConversation(bot.id, endUserId);

  // 1. Input moderation (hard rules apply to every tier).
  const mod = await moderate(message, bot.contentTier);
  if (!mod.allowed) {
    await appendMessage(conversation.id, { role: "user", content: message, flagged: true });
    await track(bot.id, endUserId, "message_blocked", { category: mod.category, source: mod.source, channel: input.channel });
    return { kind: "static", reply: mod.userMessage!, status: 200 };
  }

  // 2. Context assembly.
  const [history, memories, relationship, sheet, knowledge] = await Promise.all([
    getHistory(conversation.id, 30),
    recallMemories(bot.id, endUserId, message),
    getRelationship(bot.id, endUserId),
    getActiveSheet(bot.id),
    recallKnowledge(bot.id, message),
  ]);

  const crisis = detectCrisis(message);
  // Photos need a locked identity; never offer them during a crisis, or on Mature until its isolated pipeline is fully ready.
  const canSendPhotos = Boolean(sheet?.anchorAssetId) && !crisis && (bot.contentTier !== "mature" || matureReadiness().images);

  const system = buildSystemPrompt({
    botName: bot.name,
    persona: bot.version.persona,
    contentTier: bot.contentTier,
    memories,
    knowledge,
    relationship,
    crisis,
    canSendPhotos,
    channel: input.channel,
  });

  await appendMessage(conversation.id, { role: "user", content: message });
  await track(bot.id, endUserId, "message_sent", { conversationId: conversation.id, channel: input.channel });

  // 3. Route.
  let resolved;
  try {
    resolved = resolveModel(bot.contentTier, bot.version.modelPolicy.tier);
  } catch (err) {
    console.error("[chat] model resolution failed", err);
    return { kind: "static", reply: "I'm having trouble thinking right now. Please try again shortly.", status: 503 };
  }

  const tools = canSendPhotos ? buildTools(input) : undefined;
  return {
    kind: "llm",
    conversationId: conversation.id,
    model: resolved.model,
    modelLabel: resolved.label,
    system,
    temperature: bot.version.modelPolicy.temperature,
    tools,
    maxSteps: tools ? 2 : 1,
    messages: [
      ...history
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          role: m.role,
          content: m.attachments?.length ? `${m.content}\n[You sent ${m.attachments.length} photo(s)/video(s) here.]`.trim() : m.content,
        })),
      { role: "user" as const, content: message },
    ],
  };
}

export function attachmentsFrom(steps: TurnStep[]): string[] {
  return steps
    .flatMap((s) => s.toolResults)
    .flatMap((r) => {
      const out = r.result as { ok?: boolean; photoId?: string } | undefined;
      return MEDIA_TOOLS.has(r.toolName) && out?.ok && out.photoId ? [out.photoId] : [];
    });
}

/** Post-response work: persist the assistant message, XP, memory extraction. Runs off the hot path. */
export async function finishTurn(input: TurnInput, turn: Extract<PreparedTurn, { kind: "llm" }>, steps: TurnStep[]) {
  const { bot, endUserId, message } = input;
  try {
    const text = steps
      .map((s) => s.text)
      .join(" ")
      .trim();
    const attachments = attachmentsFrom(steps);
    if (!text && !attachments.length) return;
    const outMod = text ? await moderate(text, bot.contentTier) : { allowed: true };
    await appendMessage(turn.conversationId, {
      role: "assistant",
      content: text,
      model: turn.modelLabel,
      flagged: !outMod.allowed,
      attachments,
    });
    const { leveledUp, state } = await awardMessageXp(bot.id, endUserId);
    if (leveledUp) await track(bot.id, endUserId, "level_up", { level: state.level });
    if (text) await extractAndStoreMemories({ botId: bot.id, endUserId, userMessage: message, assistantMessage: text });
  } catch (err) {
    console.error("[chat] post-processing failed", err);
  }
}
