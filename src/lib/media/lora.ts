import "server-only";
import { and, eq } from "drizzle-orm";
import { zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { getDb, schema } from "@/lib/db";
import { storage } from "./storage";
import { falAvailable, falResult, falStatus, falSubmit, falUpload } from "./providers/fal-client";
import { download } from "./providers/types";
import { track } from "@/lib/services/analytics";

const { characterSheets, mediaAssets } = schema;

/**
 * Per-character identity LoRA (playbook §2 "LoRA at scale").
 * Trains FLUX.2 [dev] on fal from the creator-approved character sheet. Once ready, standard chat
 * photos route to fal `flux-2/lora` first (cheaper, faster, even more consistent) — see router.chainFor.
 *
 *   startLoraTraining → zip refs + captions → fal CDN → fal-ai/flux-2-trainer-v2 (queue)
 *   pollLoraTraining  → COMPLETED → copy weights to our storage, mark ready
 */
export const LORA_TRAINER = () => process.env.FAL_LORA_TRAINER ?? "fal-ai/flux-2-trainer-v2";
export const LORA_MIN_IMAGES = () => Number(process.env.LORA_MIN_IMAGES ?? 8);
const LORA_STEPS = () => Number(process.env.LORA_TRAIN_STEPS ?? 1000);
export const LORA_EST_COST_USD = () => (0.0064 * LORA_STEPS()).toFixed(2);

const SHOT_CAPTIONS: Record<string, string> = {
  front: "head and shoulders portrait, facing the camera, neutral expression",
  three_quarter_left: "head and shoulders portrait, head turned three-quarters to the left",
  three_quarter_right: "head and shoulders portrait, head turned three-quarters to the right",
  profile: "side profile portrait",
  full_body: "full body photo, standing",
  smile: "portrait, warm smile",
  laugh: "portrait, laughing",
  thoughtful: "portrait, looking off camera, thoughtful expression",
};

type QueueRef = { id: string; status_url: string; response_url: string };

export type LoraStartResult = { ok: true; mock: boolean } | { ok: false; error: string };

export async function startLoraTraining(sheetId: string): Promise<LoraStartResult> {
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (!sheet) return { ok: false, error: "Sheet not found" };
  if (sheet.status !== "ready") return { ok: false, error: "Finish and approve the character sheet first." };
  if (sheet.loraStatus === "training") return { ok: false, error: "Training is already running." };

  const refs = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.sheetId, sheetId),
        eq(mediaAssets.kind, "sheet_ref"),
        eq(mediaAssets.approved, true),
        eq(mediaAssets.status, "succeeded"),
      ),
    );
  const mock = !falAvailable();
  const usable = mock ? refs : refs.filter((r) => r.provider !== "mock");
  if (usable.length < LORA_MIN_IMAGES()) {
    return { ok: false, error: `Need at least ${LORA_MIN_IMAGES()} approved, real (non-placeholder) reference images; have ${usable.length}.` };
  }

  // Rare token so the LoRA binds identity to it without clobbering a real word.
  const trigger = `snwbt${sheetId.replace(/[^a-z0-9]/gi, "").slice(-5).toLowerCase()}`;
  let requestRef: string;

  if (mock) {
    requestRef = JSON.stringify({ id: `mock-${sheetId}`, status_url: "mock", response_url: "mock" } satisfies QueueRef);
  } else {
    const files: Record<string, Uint8Array> = {};
    let i = 0;
    for (const ref of usable) {
      const obj = ref.storageKey ? await storage().get(ref.storageKey) : null;
      if (!obj) continue;
      i++;
      const name = `img_${String(i).padStart(2, "0")}`;
      files[`${name}.jpg`] = new Uint8Array(await sharp(Buffer.from(obj.body)).jpeg({ quality: 95 }).toBuffer());
      const outfit = ref.prompt.outfit ? `, wearing ${ref.prompt.outfit}` : "";
      files[`${name}.txt`] = strToU8(`photo of ${trigger}, ${SHOT_CAPTIONS[ref.label ?? ""] ?? "portrait"}${outfit}, plain studio background`);
    }
    const zip = zipSync(files, { level: 0 });
    const zipUrl = await falUpload(zip, "application/zip", `${sheetId}.zip`);
    const sub = await falSubmit(LORA_TRAINER(), {
      image_data_url: zipUrl,
      steps: LORA_STEPS(),
      default_caption: `photo of ${trigger}`,
      output_lora_format: "fal",
    });
    requestRef = JSON.stringify({ id: sub.request_id, status_url: sub.status_url, response_url: sub.response_url } satisfies QueueRef);
  }

  await db
    .update(characterSheets)
    .set({ loraStatus: "training", loraTrigger: trigger, loraRequestId: requestRef, loraError: null })
    .where(eq(characterSheets.id, sheetId));
  await track(sheet.botId, null, "lora_training_started", { sheetId, images: usable.length, mock });
  return { ok: true, mock };
}

/** One status check. Idempotent; safe to call from Inngest steps or a polling loop. */
export async function pollLoraTraining(sheetId: string): Promise<"pending" | "ready" | "failed"> {
  const db = await getDb();
  const [sheet] = await db.select().from(characterSheets).where(eq(characterSheets.id, sheetId));
  if (!sheet || sheet.loraStatus !== "training" || !sheet.loraRequestId) {
    return sheet?.loraStatus === "ready" ? "ready" : "failed";
  }
  const ref = JSON.parse(sheet.loraRequestId) as QueueRef;

  try {
    let loraUrl: string;
    let storageKey: string | null = null;
    if (ref.status_url === "mock") {
      loraUrl = `mock://lora/${sheetId}.safetensors`;
    } else {
      const status = await falStatus(ref.status_url);
      if (status !== "COMPLETED") return "pending";
      const out = await falResult<{ diffusers_lora_file?: { url: string } }>(ref.response_url);
      if (!out.diffusers_lora_file?.url) throw new Error("Trainer returned no LoRA file");
      loraUrl = out.diffusers_lora_file.url;
      // Keep our own copy of the weights (portability: ComfyUI / other hosts, provider URL expiry).
      const weights = await download(loraUrl);
      storageKey = `private/bots/${sheet.botId}/lora/${sheetId}.safetensors`;
      await storage().put(storageKey, weights.bytes, "application/octet-stream");
    }
    await db
      .update(characterSheets)
      .set({ loraStatus: "ready", loraUrl, loraStorageKey: storageKey, loraTrainedAt: new Date() })
      .where(eq(characterSheets.id, sheetId));
    await track(sheet.botId, null, "lora_training_finished", { sheetId, ok: true });
    return "ready";
  } catch (err) {
    await failLora(sheetId, err instanceof Error ? err.message : String(err));
    return "failed";
  }
}

export async function failLora(sheetId: string, error: string) {
  const db = await getDb();
  const [sheet] = await db
    .update(characterSheets)
    .set({ loraStatus: "failed", loraError: error.slice(0, 500) })
    .where(eq(characterSheets.id, sheetId))
    .returning({ botId: characterSheets.botId });
  if (sheet) await track(sheet.botId, null, "lora_training_finished", { sheetId, ok: false, error: error.slice(0, 200) });
}

/** Turn the LoRA off (e.g. creator prefers reference-only output). */
export async function disableLora(sheetId: string) {
  const db = await getDb();
  await db.update(characterSheets).set({ loraStatus: "none" }).where(eq(characterSheets.id, sheetId));
}
