import { inngest, LORA_POLL_EVENT, MEDIA_GENERATE_EVENT, SOCIAL_PLAN_EVENT, VIDEO_GENERATE_EVENT } from "./client";
import { failLora, pollLoraTraining } from "@/lib/media/lora";
import { runAsset } from "@/lib/media/jobs";
import { onAssetSettled } from "@/lib/media/settle";
import { checkVideoAsset, submitVideoAsset } from "@/lib/media/video";
import { planWeek } from "@/lib/social/autopilot";
import { listEnabledIntegrations } from "@/lib/services/integrations";

/**
 * Durable media generation. Concurrency caps protect provider rate limits; the router already
 * handles provider fallback, so Inngest retries only cover infrastructure failures.
 */
export const generateMedia = inngest.createFunction(
  {
    id: "media-generate",
    triggers: [{ event: MEDIA_GENERATE_EVENT }],
    concurrency: { limit: Number(process.env.MEDIA_CONCURRENCY ?? 8) },
    retries: 2,
  },
  async ({ event, step }) => {
    const assetId = String((event.data as { assetId: string }).assetId);
    await step.run("generate", () => runAsset(assetId, onAssetSettled));
    return { assetId };
  },
);

/** Polls a fal LoRA training job every 30s (up to 90 min) without holding a worker. */
export const pollLora = inngest.createFunction(
  { id: "lora-poll", triggers: [{ event: LORA_POLL_EVENT }], retries: 3 },
  async ({ event, step }) => {
    const sheetId = String((event.data as { sheetId: string }).sheetId);
    for (let i = 0; i < 180; i++) {
      const state = await step.run(`check-${i}`, () => pollLoraTraining(sheetId));
      if (state !== "pending") return { sheetId, state };
      await step.sleep(`wait-${i}`, "30s");
    }
    await step.run("timeout", () => failLora(sheetId, "Training timed out after 90 minutes"));
    return { sheetId, state: "failed" };
  },
);

/** Image-to-video: submit, then check every 10s (checkVideoAsset enforces VIDEO_TIMEOUT_MS). */
export const generateVideo = inngest.createFunction(
  {
    id: "video-generate",
    triggers: [{ event: VIDEO_GENERATE_EVENT }],
    concurrency: { limit: Number(process.env.VIDEO_CONCURRENCY ?? 4) },
    retries: 2,
  },
  async ({ event, step }) => {
    const assetId = String((event.data as { assetId: string }).assetId);
    const submitted = await step.run("submit", () => submitVideoAsset(assetId));
    if (submitted !== "pending") return { assetId, state: submitted };
    for (let i = 0; i < 150; i++) {
      await step.sleep(`wait-${i}`, "10s");
      const state = await step.run(`check-${i}`, () => checkVideoAsset(assetId));
      if (state !== "pending") return { assetId, state };
    }
    return { assetId, state: "pending" };
  },
);

/** Weekly social autopilot (Mondays 15:00 UTC) — fans out one plan per enabled bot. */
export const autopilotWeekly = inngest.createFunction(
  { id: "social-autopilot-weekly", triggers: [{ cron: process.env.AUTOPILOT_CRON ?? "TZ=UTC 0 15 * * 1" }] },
  async ({ step }) => {
    const bots = await step.run("list", () => listEnabledIntegrations("zernio"));
    if (bots.length) await step.sendEvent("fan-out", bots.map((b) => ({ name: SOCIAL_PLAN_EVENT, data: { botId: b.botId } })));
    return { bots: bots.length };
  },
);

export const planSocialWeek = inngest.createFunction(
  { id: "social-plan-week", triggers: [{ event: SOCIAL_PLAN_EVENT }], concurrency: { limit: 2 }, retries: 1 },
  async ({ event, step }) => {
    const botId = String((event.data as { botId: string }).botId);
    return step.run("plan", () => planWeek(botId));
  },
);

export const functions = [generateMedia, pollLora, generateVideo, autopilotWeekly, planSocialWeek];
