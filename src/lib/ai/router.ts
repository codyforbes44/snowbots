import "server-only";
import { createOpenAI } from "@ai-sdk/openai";
import { simulateReadableStream, type LanguageModelV1 } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import type { ContentTier, ModelTier } from "@/lib/db/schema";

/**
 * Model router.
 *
 * All traffic goes through OpenRouter (one key, hundreds of models). Each
 * (contentTier, modelTier) pair maps to an ordered fallback chain; OpenRouter's
 * native `models` param retries the next model automatically if one fails or is
 * rate limited. Override any chain with env vars, e.g.
 *   MODELS_STANDARD_BALANCED="google/gemini-2.5-flash,openai/gpt-4.1-mini"
 */
const DEFAULT_CHAINS: Record<ContentTier, Record<ModelTier, string[]>> = {
  standard: {
    fast: ["meta-llama/llama-3.3-70b-instruct", "google/gemini-2.5-flash-lite"],
    balanced: ["google/gemini-2.5-flash", "openai/gpt-4.1-mini"],
    premium: ["anthropic/claude-sonnet-4.5", "openai/gpt-4.1"],
  },
  // Mature tier must only use providers whose AUP permits adult content.
  // Kept intentionally empty-by-default: configure explicitly via env.
  mature: { fast: [], balanced: [], premium: [] },
};

export function modelChain(contentTier: ContentTier, modelTier: ModelTier): string[] {
  const envKey = `MODELS_${contentTier.toUpperCase()}_${modelTier.toUpperCase()}`;
  const fromEnv = process.env[envKey]?.split(",").map((s) => s.trim()).filter(Boolean);
  return fromEnv?.length ? fromEnv : DEFAULT_CHAINS[contentTier][modelTier];
}

export const isMockMode = () => !process.env.OPENROUTER_API_KEY;

/** Injects OpenRouter fallback chain + attribution headers into each request. */
function openRouterFetch(chain: string[]): typeof fetch {
  return async (input, init) => {
    if (init?.body && typeof init.body === "string" && chain.length > 1) {
      const body = JSON.parse(init.body);
      body.models = chain;
      init = { ...init, body: JSON.stringify(body) };
    }
    return fetch(input, init);
  };
}

export type ResolvedModel = { model: LanguageModelV1; label: string };

export function resolveModel(contentTier: ContentTier, modelTier: ModelTier): ResolvedModel {
  if (isMockMode()) return { model: mockModel(), label: "mock/snowbots-dev" };

  const chain = modelChain(contentTier, modelTier);
  if (chain.length === 0) {
    throw new Error(
      `No models configured for tier ${contentTier}/${modelTier}. Set MODELS_${contentTier.toUpperCase()}_${modelTier.toUpperCase()}.`,
    );
  }
  const provider = createOpenAI({
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY,
    compatibility: "compatible",
    headers: {
      "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
      "X-Title": "SnowBots",
    },
    fetch: openRouterFetch(chain),
  });
  return { model: provider.chat(chain[0]), label: chain[0] };
}

/** Cheap model for background jobs (memory extraction, persona drafting). */
export function utilityModel(): LanguageModelV1 | null {
  if (isMockMode()) return null;
  return resolveModel("standard", "fast").model;
}

/**
 * Vision-capable model for image QA (SFW only: never send Mature images here).
 * Override with MODELS_VISION="google/gemini-2.5-flash,openai/gpt-4.1-mini".
 */
export function visionModel(): ResolvedModel | null {
  if (isMockMode()) return null;
  const chain = process.env.MODELS_VISION?.split(",").map((s) => s.trim()).filter(Boolean) ?? [
    "google/gemini-2.5-flash",
    "openai/gpt-4.1-mini",
  ];
  if (!chain.length) return null;
  const provider = createOpenAI({
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY,
    compatibility: "compatible",
    headers: { "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000", "X-Title": "SnowBots" },
    fetch: openRouterFetch(chain),
  });
  return { model: provider.chat(chain[0]), label: chain[0] };
}

// ---------------------------------------------------------------------------
// Dev mock: lets the full product run without any API keys.
// ---------------------------------------------------------------------------
type MockDecision = { kind: "text"; text: string } | { kind: "tool"; toolName: string; args: Record<string, unknown> };
type MockOptions = Parameters<LanguageModelV1["doGenerate"]>[0];

/** Deterministic dev "LLM": exercises the photo/edit/video tools on keywords, otherwise echoes. */
function mockDecide({ prompt, mode }: MockOptions): MockDecision {
  const last = prompt[prompt.length - 1];

  // Second step after a tool ran: acknowledge the media result.
  if (last?.role === "tool") {
    const result = last.content[0]?.result as { ok?: boolean; reason?: string; locked?: boolean } | undefined;
    const isVideo = last.content[0]?.toolName === "send_video";
    const text = !result?.ok
      ? `Hmm, I couldn't send that ${isVideo ? "video" : "photo"} (${result?.reason ?? "error"}). (dev mock)`
      : result.locked
        ? "Ooh, I took one just for you… 😏 unlock it to see! (dev mock)"
        : isVideo
          ? "Filming a little clip for you — give me a minute! 🎬 (dev mock)"
          : "Here you go — just took this one for you! 📸 (dev mock)";
    return { kind: "text", text };
  }

  const lastUser = [...prompt].reverse().find((m) => m.role === "user");
  const text =
    lastUser && Array.isArray(lastUser.content) ? lastUser.content.map((p) => (p.type === "text" ? p.text : "")).join(" ") : "";
  const hasTool = (name: string) => mode.type === "regular" && Boolean(mode.tools?.some((t) => t.name === name));

  if (hasTool("send_video") && /\b(video|clip|animate|gif)s?\b/i.test(text)) {
    return { kind: "tool", toolName: "send_video", args: { motion: "she smiles, waves at the camera and brushes snow off her hat" } };
  }
  if (hasTool("edit_photo") && /\b(same (pic|photo|picture)|change|instead|edit)\b/i.test(text)) {
    return { kind: "tool", toolName: "edit_photo", args: { instruction: text.slice(0, 280) } };
  }
  if (hasTool("send_photo") && /\b(pic|pics|picture|photo|selfie)s?\b/i.test(text)) {
    return { kind: "tool", toolName: "send_photo", args: { scene: "cozy ski lodge by a crackling fireplace at dusk", framing: "selfie", mood: "warm smile" } };
  }
  return { kind: "text", text: `(dev mock — add OPENROUTER_API_KEY for real replies) You said: "${text.slice(0, 140)}". Tell me more! ❄️` };
}

function mockModel(): LanguageModelV1 {
  const rawCall = { rawPrompt: null, rawSettings: {} };
  const finish = (finishReason: "stop" | "tool-calls", completionTokens = 0) => ({
    type: "finish" as const,
    finishReason,
    usage: { promptTokens: 0, completionTokens },
  });
  const toolCallPart = (d: Extract<MockDecision, { kind: "tool" }>) => ({
    toolCallType: "function" as const,
    toolCallId: `call_${Date.now()}`,
    toolName: d.toolName,
    args: JSON.stringify(d.args),
  });

  return new MockLanguageModelV1({
    doStream: async (options) => {
      const d = mockDecide(options);
      if (d.kind === "tool") {
        return {
          stream: simulateReadableStream({ initialDelayInMs: 150, chunks: [{ type: "tool-call" as const, ...toolCallPart(d) }, finish("tool-calls")] }),
          rawCall,
        };
      }
      const words = d.text.split(/(\s+)/);
      return {
        stream: simulateReadableStream({
          initialDelayInMs: 150,
          chunkDelayInMs: 25,
          chunks: [...words.map((w) => ({ type: "text-delta" as const, textDelta: w })), finish("stop", words.length)],
        }),
        rawCall,
      };
    },
    doGenerate: async (options) => {
      const d = mockDecide(options);
      return d.kind === "tool"
        ? { toolCalls: [toolCallPart(d)], finishReason: "tool-calls", usage: { promptTokens: 0, completionTokens: 0 }, rawCall }
        : { text: d.text, finishReason: "stop", usage: { promptTokens: 0, completionTokens: d.text.length }, rawCall };
    },
  });
}
