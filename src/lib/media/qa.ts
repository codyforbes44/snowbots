import "server-only";
import { generateObject } from "ai";
import sharp from "sharp";
import { z } from "zod";
import { visionModel } from "@/lib/ai/router";
import type { ImageQa, MediaKind } from "@/lib/db/schema";
import type { ContentTier } from "./types";

/**
 * Automated image QA (playbook §5): a vision model grades every user-facing image for
 * anatomy (hands, eyes), stray text/logos and prompt match, and doubles as an age-appearance
 * safety check. When the character has an anchor portrait, the same call also scores the
 * face match against it (identity drift). runAsset() generates best-of-N candidates,
 * regenerates below-threshold images and ships the best attempt.
 *
 * Config (all optional):
 *   MEDIA_QA=off                 disable (default on whenever OPENROUTER_API_KEY is set)
 *   MEDIA_QA_MIN_SCORE=7         pass threshold, 1-10
 *   MEDIA_QA_RETRIES=1           extra generations when an image fails
 *   MEDIA_QA_KINDS=chat_photo,edit,social_post
 *   MEDIA_FACE_MIN=7             face-match pass threshold vs the anchor, 1-10 (MEDIA_FACE_MATCH=off disables)
 *   MEDIA_BEST_OF_PREMIUM=2      parallel candidates for premium photos (1-4)
 *   MEDIA_BEST_OF_STANDARD=1     … standard photos
 *   MEDIA_BEST_OF_EDIT=1         … edits (2 = one Kontext + one FLUX.2 candidate)
 *   MODELS_VISION=...            OpenRouter vision chain (see ai/router.ts)
 *
 * QA never fails a job on its own (a QA outage ships the image unscored); the only hard stop
 * is a subject who may not be an adult, which is treated as a moderation block.
 */

const DEFAULT_KINDS: MediaKind[] = ["chat_photo", "edit", "social_post"];

export function qaSettings() {
  const kinds = process.env.MEDIA_QA_KINDS?.split(",").map((s) => s.trim()).filter(Boolean) as MediaKind[] | undefined;
  return {
    enabled: process.env.MEDIA_QA !== "off",
    minScore: clamp(Number(process.env.MEDIA_QA_MIN_SCORE ?? 7), 1, 10),
    retries: clamp(Math.floor(Number(process.env.MEDIA_QA_RETRIES ?? 1)), 0, 3),
    kinds: kinds?.length ? kinds : DEFAULT_KINDS,
    faceMatch: process.env.MEDIA_FACE_MATCH !== "off",
    faceMin: clamp(Number(process.env.MEDIA_FACE_MIN ?? 7), 1, 10),
  };
}

/** Parallel candidates for the first round. Only >1 when a grader can pick between them. */
export function bestOfFor(route: string | null | undefined): number {
  const raw =
    route === "chat_premium"
      ? (process.env.MEDIA_BEST_OF_PREMIUM ?? 2)
      : route === "edit"
        ? (process.env.MEDIA_BEST_OF_EDIT ?? 1)
        : route === "chat_standard"
          ? (process.env.MEDIA_BEST_OF_STANDARD ?? 1)
          : 1;
  return clamp(Math.floor(Number(raw)), 1, 4);
}

function clamp(n: number, lo: number, hi: number) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

/** Should this asset be graded? Mature images are never sent to the (SFW) vision provider. */
export function shouldQa(kind: MediaKind, tier: ContentTier, provider: string): boolean {
  const s = qaSettings();
  return s.enabled && tier !== "mature" && (provider !== "mock" || process.env.MEDIA_QA_INCLUDE_MOCK === "1") && s.kinds.includes(kind);
}

const baseShape = {
  appearsAdult: z.boolean().describe("true only if every person clearly appears to be an adult (25+). false if anyone could plausibly be under 18."),
  handsOk: z.boolean().describe("hands/fingers anatomically correct, or not visible"),
  eyesOk: z.boolean().describe("eyes symmetric, natural, correctly aligned gaze"),
  textFree: z.boolean().describe("no visible text, lettering, logos, brand marks or watermarks anywhere"),
  matchesPrompt: z.boolean().describe("scene, outfit, framing and action match the request"),
  score: z.number().min(1).max(10).describe("overall quality as a believable candid photo, 1-10; subtract for each problem"),
  issues: z.array(z.string()).max(5).describe("short notes on concrete defects, empty if none"),
};
const gradeSchema = z.object(baseShape);
const identityShape = {
  sameIdentity: z.boolean().describe("true if the person in the PHOTO TO GRADE is clearly the same fictional character as in the IDENTITY REFERENCE"),
  identity: z
    .number()
    .min(1)
    .max(10)
    .describe("face match to the IDENTITY REFERENCE, 1-10: face shape, eyes, nose, lips, brows, hairline, hair color, skin tone. 9-10 unmistakably the same person; 5 or less a different person. Ignore outfit, pose, lighting and expression."),
};
const gradeWithIdentitySchema = z.object({ ...baseShape, ...identityShape });

export type QaGrade = z.infer<typeof gradeSchema> & Partial<z.infer<z.ZodObject<typeof identityShape>>>;
export type QaInput = {
  bytes: Uint8Array;
  mime: string;
  promptText: string;
  /** The character's anchor portrait; enables the face-match score. */
  reference?: { bytes: Uint8Array; mime: string };
};
export type QaGrader = (input: QaInput) => Promise<(QaGrade & { model: string }) | null>;

const toSmallJpeg = async (bytes: Uint8Array) =>
  new Uint8Array(await sharp(bytes).resize(768, 768, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer());

/** Default grader: downscale (cheaper, faster) then ask the vision model for a structured grade. */
const visionGrader: QaGrader = async ({ bytes, mime, promptText, reference }) => {
  const vm = visionModel();
  if (!vm || mime === "image/svg+xml") return null;
  const small = await toSmallJpeg(bytes);
  const ref = reference && reference.mime !== "image/svg+xml" ? await toSmallJpeg(reference.bytes) : null;
  const intro = `You are a strict photo editor reviewing an AI-generated photo of a fictional adult character before it is sent to a customer.\n\nThe image was generated from this request:\n"""${promptText.slice(0, 2000)}"""\n\n`;
  const rubric =
    "Look closely at hands, fingers, eyes, teeth, limbs, and any text or logos on clothing, hats, props or signs (gibberish lettering counts as text). A clean, believable photo with no defects scores 8-10.";
  const content = ref
    ? [
        { type: "text" as const, text: `${intro}IMAGE 1 is the character's IDENTITY REFERENCE (the canonical portrait). Do not grade it.` },
        { type: "image" as const, image: ref, mimeType: "image/jpeg" },
        { type: "text" as const, text: `IMAGE 2 is the PHOTO TO GRADE. ${rubric} Also judge whether IMAGE 2 shows the same character as IMAGE 1 — identity drift is a defect.` },
        { type: "image" as const, image: small, mimeType: "image/jpeg" },
      ]
    : [
        { type: "text" as const, text: `${intro}Grade it. ${rubric}` },
        { type: "image" as const, image: small, mimeType: "image/jpeg" },
      ];
  const { object } = await generateObject({
    model: vm.model,
    schema: ref ? gradeWithIdentitySchema : gradeSchema,
    maxTokens: 700,
    abortSignal: AbortSignal.timeout(Number(process.env.MEDIA_QA_TIMEOUT_MS ?? 30_000)),
    messages: [{ role: "user", content }],
  });
  return { ...(object as QaGrade), model: vm.label };
};

let grader: QaGrader = visionGrader;
let testGrader = false;

/** Test hook: swap the grader (pass null to restore the vision model). */
export function setQaGraderForTests(g: QaGrader | null) {
  grader = g ?? visionGrader;
  testGrader = Boolean(g);
}

/** Can anything grade images right now? (Best-of-N is pointless without a judge.) */
export function graderAvailable(): boolean {
  return testGrader || visionModel() != null;
}

/** Grades one image. Returns null if grading was unavailable or errored (caller ships unscored). */
export async function gradeImage(input: QaInput): Promise<ImageQa | null> {
  try {
    const s = qaSettings();
    const g = await grader(s.faceMatch ? input : { ...input, reference: undefined });
    if (!g) return null;
    const score = Math.round(g.score * 10) / 10;
    const identity = typeof g.identity === "number" ? Math.round(g.identity * 10) / 10 : undefined;
    const identityOk = identity == null || (identity >= s.faceMin && g.sameIdentity !== false);
    return {
      score,
      pass: g.appearsAdult && score >= s.minScore && g.textFree && identityOk,
      appearsAdult: g.appearsAdult,
      handsOk: g.handsOk,
      eyesOk: g.eyesOk,
      textFree: g.textFree,
      matchesPrompt: g.matchesPrompt,
      issues: g.issues.slice(0, 5).map((x) => x.slice(0, 160)),
      model: g.model,
      tries: 1,
      ...(identity != null ? { identity, sameIdentity: g.sameIdentity ?? identity >= s.faceMin } : {}),
    };
  } catch (err) {
    console.warn("[media-qa] grading failed; shipping unscored", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Ranking: an image that passes beats one that doesn't; then the higher combined quality + face-match wins. */
export function betterQa(a: ImageQa, b: ImageQa): boolean {
  if (a.pass !== b.pass) return a.pass;
  return rankScore(a) > rankScore(b);
}

const rankScore = (q: ImageQa) => (q.identity != null ? (q.score + q.identity) / 2 : q.score);
