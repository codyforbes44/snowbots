import "server-only";
import type { ContentTier, MediaKind } from "@/lib/db/schema";
import { bflProvider } from "./providers/bfl";
import { falProvider } from "./providers/fal";
import { mockProvider } from "./providers/mock";
import { xaiProvider } from "./providers/xai";
import { comfyProvider } from "./providers/comfy";
import {
  ContentModeratedError,
  type GenerateRequest,
  type GenerateResult,
  type ImageProvider,
  type ProviderId,
} from "./providers/types";

const PROVIDERS: Record<ProviderId, ImageProvider> = { bfl: bflProvider, fal: falProvider, xai: xaiProvider, comfy: comfyProvider, mock: mockProvider };

/**
 * Providers whose terms permit adult content. Mature chains may ONLY contain these; BFL, fal and
 * xAI are SFW-only by AUP. Comfy is listed because it runs operator-chosen open-weight models,
 * but the operator must confirm Comfy Cloud's own terms before enabling MEDIA_CHAIN_MATURE.
 */
export const MATURE_PERMITTED: ProviderId[] = ["comfy"];

export type ChainEntry = { provider: ProviderId; model: string };

/**
 * Routing matrix (see image_generation_playbook §3). Quality-critical identity work goes to
 * first-party BFL FLUX.2 [max]; fal is the fallback / volume path.
 * Override per job type: MEDIA_CHAIN_SHEET="bfl:flux-2-max,bfl:flux-2-pro,fal:fal-ai/flux-2"
 */
const XAI_IMAGE_MODEL = process.env.XAI_IMAGE_MODEL ?? "grok-imagine-image-2.0";
const LORA_MODEL = process.env.FAL_LORA_MODEL ?? "fal-ai/flux-2/lora";

const DEFAULT_CHAINS: Record<"sheet" | "chat_premium" | "chat_standard" | "edit", ChainEntry[]> = {
  sheet: [
    { provider: "bfl", model: "flux-2-max" },
    { provider: "bfl", model: "flux-2-pro" },
    { provider: "fal", model: "fal-ai/flux-2-pro" },
  ],
  chat_premium: [
    { provider: "bfl", model: "flux-2-pro" },
    { provider: "fal", model: "fal-ai/flux-2-pro" },
    { provider: "xai", model: XAI_IMAGE_MODEL },
  ],
  chat_standard: [
    { provider: "fal", model: "fal-ai/flux-2" },
    { provider: "bfl", model: "flux-2-klein-9b" },
    { provider: "xai", model: XAI_IMAGE_MODEL },
  ],
  // Kontext first for precise local edits; FLUX.2 multi-reference (BFL's current recommendation
  // for editing) is the fallback and the alternate candidate when MEDIA_BEST_OF_EDIT ≥ 2.
  edit: [
    { provider: "bfl", model: "flux-kontext-pro" },
    { provider: "fal", model: "fal-ai/flux-pro/kontext" },
    { provider: "bfl", model: "flux-2-pro" },
    { provider: "fal", model: "fal-ai/flux-2-pro" },
    { provider: "xai", model: XAI_IMAGE_MODEL },
  ],
};

export type RouteKey = keyof typeof DEFAULT_CHAINS;

export function routeKeyFor(kind: MediaKind, premium = false): RouteKey {
  if (kind === "anchor_candidate" || kind === "sheet_ref") return "sheet";
  if (kind === "edit") return "edit";
  return premium ? "chat_premium" : "chat_standard";
}

function parseChain(raw: string | undefined): ChainEntry[] | null {
  if (!raw) return null;
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [provider, ...rest] = s.split(":");
      return { provider: provider as ProviderId, model: rest.join(":") };
    })
    .filter((e) => e.provider in PROVIDERS && e.model);
  return entries.length ? entries : null;
}

/**
 * @param opts.lora the character has a trained LoRA: put fal FLUX.2 [dev]+LoRA first for standard photos
 *                  (cheapest + most consistent) and right after BFL for premium/edits (playbook §3).
 */
export function chainFor(key: RouteKey, tier: ContentTier, opts: { lora?: boolean } = {}): ChainEntry[] {
  if (tier === "mature") {
    // Phase E: isolated Mature pipeline (self-hosted ComfyUI / vetted provider). Never route to SFW providers.
    const mature = parseChain(process.env.MEDIA_CHAIN_MATURE);
    if (!mature) throw new Error("Mature image pipeline is not configured.");
    const banned = mature.filter((e) => !MATURE_PERMITTED.includes(e.provider));
    if (banned.length) throw new Error(`MEDIA_CHAIN_MATURE contains SFW-only providers: ${banned.map((e) => e.provider).join(", ")}`);
    const live = mature.filter((e) => PROVIDERS[e.provider].available());
    if (!live.length) throw new Error("Mature image pipeline has no available provider.");
    return live;
  }
  let configured = parseChain(process.env[`MEDIA_CHAIN_${key.toUpperCase()}`]) ?? DEFAULT_CHAINS[key];
  if (opts.lora && key !== "sheet") {
    const loraEntry: ChainEntry = { provider: "fal", model: LORA_MODEL };
    const at = key === "chat_standard" ? 0 : Math.max(0, configured.findIndex((e) => e.provider !== "bfl"));
    configured = [...configured.slice(0, at), loraEntry, ...configured.slice(at)];
  }
  const live = configured.filter((e) => PROVIDERS[e.provider].available());
  return live.length ? live : [{ provider: "mock", model: "mock/placeholder" }];
}

export const isMediaMockMode = () => !bflProvider.available() && !falProvider.available() && !xaiProvider.available();

// ---------------------------------------------------------------------------
// Circuit breaker: after 3 consecutive failures, skip a provider/model for 60s.
// ---------------------------------------------------------------------------
const breaker = new Map<string, { failures: number; openUntil: number }>();
const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 60_000;

function isOpen(k: string) {
  const s = breaker.get(k);
  return Boolean(s && s.openUntil > Date.now());
}
function recordFailure(k: string) {
  const s = breaker.get(k) ?? { failures: 0, openUntil: 0 };
  s.failures += 1;
  if (s.failures >= FAILURE_THRESHOLD) {
    s.openUntil = Date.now() + COOLDOWN_MS;
    s.failures = 0;
  }
  breaker.set(k, s);
}
function recordSuccess(k: string) {
  breaker.delete(k);
}

export type RoutedResult = GenerateResult & { provider: ProviderId };

/** Runs the request down the fallback chain. Provider moderation stops the chain (no provider-shopping). */
export async function generateWithFallback(chain: ChainEntry[], req: GenerateRequest): Promise<RoutedResult> {
  const errors: string[] = [];
  const candidates = chain.filter((e) => !isOpen(`${e.provider}:${e.model}`));
  const usable = (candidates.length ? candidates : chain).filter((e) => req.lora || !e.model.includes("/lora"));
  for (const entry of usable) {
    const k = `${entry.provider}:${entry.model}`;
    const provider = PROVIDERS[entry.provider];
    try {
      const refs = req.references.slice(0, provider.maxReferences);
      const result = await provider.generate({ ...req, references: refs }, entry.model);
      recordSuccess(k);
      return { ...result, provider: entry.provider };
    } catch (err) {
      if (err instanceof ContentModeratedError) throw err;
      recordFailure(k);
      errors.push(`${k}: ${err instanceof Error ? err.message : String(err)}`);
      console.warn("[media] provider failed, falling back", k, err);
    }
  }
  throw new Error(`All providers failed — ${errors.join(" | ")}`);
}
