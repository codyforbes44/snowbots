import "server-only";
import { after } from "next/server";
import { inngest, inngestEnabled, LORA_POLL_EVENT, MEDIA_GENERATE_EVENT, VIDEO_GENERATE_EVENT } from "@/lib/jobs/client";
import { pollLoraTraining } from "./lora";
import { runAssets } from "./jobs";
import { onAssetSettled } from "./settle";

/**
 * Enqueues media jobs.
 * - Inngest (durable, retried, survives deploys) when configured.
 * - Otherwise in-process after the response (single-instance dev/staging).
 */
export async function enqueueMedia(ids: string[]) {
  if (!ids.length) return;
  if (inngestEnabled()) {
    await inngest.send(ids.map((assetId) => ({ name: MEDIA_GENERATE_EVENT, data: { assetId } })));
    return;
  }
  const run = () => runAssets(ids, onAssetSettled);
  try {
    after(run);
  } catch {
    // Outside a request scope (scripts/tests): run detached.
    void run();
  }
}

/** Starts background polling for a LoRA training job (Inngest, or a detached in-process loop). */
export async function enqueueLoraPoll(sheetId: string) {
  if (inngestEnabled()) {
    await inngest.send({ name: LORA_POLL_EVENT, data: { sheetId } });
    return;
  }
  const intervalMs = Number(process.env.LORA_POLL_INTERVAL_MS ?? 30_000);
  const loop = async (attempt: number): Promise<void> => {
    const state = await pollLoraTraining(sheetId).catch(() => "pending" as const);
    if (state === "pending" && attempt < 180) {
      setTimeout(() => void loop(attempt + 1), intervalMs);
    }
  };
  // Detached on purpose: training takes minutes, far longer than any request.
  setTimeout(() => void loop(0), Math.min(intervalMs, 2000));
}

/**
 * Image-to-video: submit, then poll until the clip is ready (minutes).
 * Inngest sleeps between checks without holding a worker; the in-process fallback uses detached timers
 * (does not survive restarts — use Inngest in production).
 */
export async function enqueueVideo(assetId: string) {
  if (inngestEnabled()) {
    await inngest.send({ name: VIDEO_GENERATE_EVENT, data: { assetId } });
    return;
  }
  // Lazy import: video.ts imports this module.
  const { submitVideoAsset, checkVideoAsset } = await import("./video");
  const intervalMs = Number(process.env.VIDEO_POLL_INTERVAL_MS ?? 5000);
  const loop = async (attempt: number): Promise<void> => {
    const state = await checkVideoAsset(assetId).catch(() => "pending" as const);
    if (state === "pending" && attempt < 400) setTimeout(() => void loop(attempt + 1), intervalMs);
  };
  setTimeout(() => {
    void submitVideoAsset(assetId)
      .then((s) => {
        if (s === "pending") setTimeout(() => void loop(0), intervalMs);
      })
      .catch((e) => console.error("[video] submit failed", e));
  }, 0);
}
