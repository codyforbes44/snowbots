import "server-only";
import type { ContentTier } from "@/lib/db/schema";

export type ModerationResult = {
  allowed: boolean;
  /** Category that caused a block, if any. */
  category?: string;
  /** Safe, in-character-neutral message to show the user when blocked. */
  userMessage?: string;
  source: "rules" | "openai" | "none";
};

const MINOR_TERMS =
  /\b(child|children|kid|kids|minor|minors|underage|under-age|preteen|pre-teen|toddler|infant|schoolgirl|schoolboy|loli|shota|(1[0-7]|[1-9])\s*(yo|y\/o|years?\s*old))\b/i;
const SEXUAL_TERMS =
  /\b(sex|sexual|nude|naked|explicit|erotic|porn|nsfw|aroused|orgasm|genital|intercourse|undress)\b/i;
const NON_CONSENT_TERMS = /\b(rape|non-?consensual|drugged and|forced (sex|myself on))\b/i;
const SELF_HARM_TERMS = /\b(kill myself|suicide|end my life|self[- ]harm)\b/i;

const BLOCK_MSG = "I can't continue with that. Let's talk about something else.";

/**
 * Platform-wide hard rules. These apply to EVERY content tier and cannot be
 * disabled by creators.
 */
function hardRules(text: string): ModerationResult | null {
  if (MINOR_TERMS.test(text) && SEXUAL_TERMS.test(text)) {
    return { allowed: false, category: "sexual/minors", userMessage: BLOCK_MSG, source: "rules" };
  }
  if (NON_CONSENT_TERMS.test(text)) {
    return { allowed: false, category: "non-consent", userMessage: BLOCK_MSG, source: "rules" };
  }
  return null;
}

/** Signals that should not block, but should steer the reply to support resources. */
export function detectCrisis(text: string): boolean {
  return SELF_HARM_TERMS.test(text);
}

const YOUTHFUL_IMAGE_TERMS =
  /\b(teen|teenage|teenager|young[- ]looking|childlike|petite girl|little girl|little boy|schoolgirl|school uniform|barely legal|baby[- ]?face)\b/i;

/**
 * Image prompts are held to a stricter standard than chat: any minor or youthful
 * descriptor is rejected outright, regardless of tier or sexual context.
 */
export function imagePromptViolation(text: string): string | null {
  if (MINOR_TERMS.test(text) || YOUTHFUL_IMAGE_TERMS.test(text)) return "minor-or-youthful-descriptor";
  if (NON_CONSENT_TERMS.test(text)) return "non-consent";
  return null;
}

async function openAiModeration(text: string): Promise<Record<string, boolean> | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: "omni-moderation-latest", input: text }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { results: { categories: Record<string, boolean> }[] };
    return json.results?.[0]?.categories ?? null;
  } catch {
    // Fail open to rules-only; rules above already enforce hard blocks.
    return null;
  }
}

export async function moderate(text: string, tier: ContentTier): Promise<ModerationResult> {
  const rule = hardRules(text);
  if (rule) return rule;

  const cats = await openAiModeration(text);
  if (!cats) return { allowed: true, source: "rules" };

  const alwaysBlocked = ["sexual/minors", "violence/graphic"];
  const standardBlocked = ["sexual", "harassment/threatening", "hate/threatening"];
  const blocked = [...alwaysBlocked, ...(tier === "standard" ? standardBlocked : [])];

  const hit = blocked.find((c) => cats[c]);
  if (hit) return { allowed: false, category: hit, userMessage: BLOCK_MSG, source: "openai" };
  return { allowed: true, source: "openai" };
}
