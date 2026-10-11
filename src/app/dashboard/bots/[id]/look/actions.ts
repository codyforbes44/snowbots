"use server";

import { revalidatePath } from "next/cache";
import {
  activateSheet,
  chooseAnchor,
  regenerateAsset,
  reopenSheetForRegeneration,
  setApproval,
  setAvatarFromAsset,
  startSheet,
} from "@/lib/media/character-sheet";
import { enqueueLoraPoll, enqueueMedia } from "@/lib/media/dispatch";
import { disableLora, pollLoraTraining, startLoraTraining } from "@/lib/media/lora";
import { updateBotMeta } from "@/lib/services/bots";
import type { ActionState } from "@/app/dashboard/actions";
import { assertBotScope, guardState } from "@/lib/auth/guards";

const path = (botId: string) => `/dashboard/bots/${botId}/look`;

export async function startSheetAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const look = String(fd.get("look") ?? "").trim().slice(0, 600) || undefined;
  try {
    const { assetIds } = await startSheet(botId, look);
    await enqueueMedia(assetIds);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not start character sheet." };
  }
  revalidatePath(path(botId));
  return { ok: "Generating face candidates…" };
}

export async function chooseAnchorAction(botId: string, sheetId: string, assetId: string) {
  await assertBotScope(botId, { sheet: sheetId, asset: assetId });
  const ids = await chooseAnchor(sheetId, assetId);
  await enqueueMedia(ids);
  revalidatePath(path(botId));
}

export async function regenerateAction(botId: string, assetId: string) {
  await assertBotScope(botId, { asset: assetId });
  const sheetId = await regenerateAsset(assetId);
  if (sheetId) await reopenSheetForRegeneration(sheetId);
  await enqueueMedia([assetId]);
  revalidatePath(path(botId));
}

export async function toggleApprovalAction(botId: string, assetId: string, approved: boolean) {
  await assertBotScope(botId, { asset: assetId });
  await setApproval(assetId, approved);
  revalidatePath(path(botId));
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature required by useActionState
export async function activateSheetAction(botId: string, sheetId: string, _: ActionState): Promise<ActionState> {
  const g = await guardState(botId, { sheet: sheetId });
  if (g.error) return { error: g.error };
  try {
    await activateSheet(sheetId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not activate sheet." };
  }
  revalidatePath(path(botId));
  revalidatePath(`/dashboard/bots/${botId}`);
  return { ok: "Character sheet is live and the avatar was updated." };
}

export async function setAvatarAction(botId: string, assetId: string) {
  await assertBotScope(botId, { asset: assetId });
  await setAvatarFromAsset(botId, assetId);
  revalidatePath(path(botId));
  revalidatePath(`/dashboard/bots/${botId}`);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature required by useActionState
export async function trainLoraAction(botId: string, sheetId: string, _: ActionState): Promise<ActionState> {
  const g = await guardState(botId, { sheet: sheetId });
  if (g.error) return { error: g.error };
  try {
    const res = await startLoraTraining(sheetId);
    if (!res.ok) return { error: res.error };
    await enqueueLoraPoll(sheetId);
    revalidatePath(path(botId));
    return { ok: res.mock ? "Mock training started (completes in a few seconds)." : "Training started on fal — usually 10–30 minutes." };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not start training." };
  }
}

export async function checkLoraAction(botId: string, sheetId: string) {
  await assertBotScope(botId, { sheet: sheetId });
  await pollLoraTraining(sheetId);
  revalidatePath(path(botId));
}

export async function disableLoraAction(botId: string, sheetId: string) {
  await assertBotScope(botId, { sheet: sheetId });
  await disableLora(sheetId);
  revalidatePath(path(botId));
}

export async function savePhotoPricingAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const mode = fd.get("mode") === "blur_unlock" ? "blur_unlock" : "pay_per_photo";
  const clamp = (v: FormDataEntryValue | null, min: number, max: number, dflt: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= min ? Math.min(n, max) : dflt;
  };
  await updateBotMeta(botId, {
    photoPricing: {
      mode,
      unlockCost: clamp(fd.get("unlockCost"), 1, 1000, 8),
      freePerDay: clamp(fd.get("freePerDay"), 0, 100, 10),
    },
  });
  revalidatePath(path(botId));
  return { ok: "Photo pricing saved." };
}
