import "server-only";
import type { MediaAssetRow } from "./types";
import { onSheetAssetSettled } from "./character-sheet";
import { refund } from "@/lib/services/credits";
import { track } from "@/lib/services/analytics";

/** Single post-job hook for every media kind. Must be idempotent (queues may retry). */
export async function onAssetSettled(asset: MediaAssetRow) {
  if (asset.kind === "anchor_candidate" || asset.kind === "sheet_ref") {
    await onSheetAssetSettled(asset);
    return;
  }
  if (asset.kind === "social_post") {
    // Lazy import keeps the social module (and its Zernio client) out of the chat hot path.
    const { onSocialAssetSettled } = await import("@/lib/social/autopilot");
    await onSocialAssetSettled(asset);
    return;
  }
  if (asset.kind === "chat_photo" || asset.kind === "edit" || asset.kind === "video") {
    const noun = asset.kind === "video" ? "video" : "photo";
    if (asset.status === "failed" || asset.status === "blocked") {
      await refund(asset.id);
      await track(asset.botId, asset.endUserId, `${noun}_failed`, { assetId: asset.id, status: asset.status });
    } else if (asset.status === "succeeded") {
      await track(asset.botId, asset.endUserId, `${noun}_delivered`, { assetId: asset.id, model: asset.model });
    }
    if (asset.delivery?.channel === "manychat") {
      const { pushManychatMedia } = await import("@/lib/channels/manychat");
      await pushManychatMedia(asset).catch((e) => console.error("[manychat] push failed", asset.id, e));
    }
  }
}
