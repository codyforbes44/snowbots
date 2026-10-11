import "server-only";
import { generateObject } from "ai";
import { z } from "zod";
import type { Persona, StructuredPrompt } from "@/lib/db/schema";
import { utilityModel } from "@/lib/ai/router";

/**
 * Art Director: owns the visual identity of every persona.
 * - Writes the canonical identity block once (included verbatim in every prompt).
 * - Composes structured prompts so only the *scene* varies between images.
 */

export const DEFAULT_STYLE_BLOCK =
  "photorealistic, candid smartphone photo, natural skin texture with pores, realistic proportions, subtle film grain, no text, no watermark";

const SHEET_LIGHTING = "soft, even diffused studio lighting, no harsh shadows";
const SHEET_SCENE = "plain light-gray seamless studio background";
const SHEET_CAMERA = "85mm portrait lens, eye level, sharp focus on the face";

/** Character sheet shot list. `front` is the anchor; the rest are generated from it. */
export const SHEET_SHOTS: { label: string; shot: string; action?: string; aspect: "4:5" | "2:3" }[] = [
  { label: "front", shot: "head-and-shoulders portrait, facing the camera directly", action: "relaxed neutral expression", aspect: "4:5" },
  { label: "three_quarter_left", shot: "head-and-shoulders portrait, head turned three-quarters to the left", action: "neutral expression", aspect: "4:5" },
  { label: "three_quarter_right", shot: "head-and-shoulders portrait, head turned three-quarters to the right", action: "neutral expression", aspect: "4:5" },
  { label: "profile", shot: "head-and-shoulders side profile facing left", action: "neutral expression", aspect: "4:5" },
  { label: "full_body", shot: "full-body shot from head to toe, standing", action: "relaxed natural pose, arms at sides", aspect: "2:3" },
  { label: "smile", shot: "head-and-shoulders portrait, facing camera", action: "warm, genuine smile", aspect: "4:5" },
  { label: "laugh", shot: "head-and-shoulders portrait, slight head tilt", action: "laughing naturally, eyes crinkled", aspect: "4:5" },
  { label: "thoughtful", shot: "head-and-shoulders portrait, looking slightly off-camera", action: "thoughtful, calm expression", aspect: "4:5" },
];

const identitySchema = z.object({
  identityBlock: z
    .string()
    .describe(
      "One dense paragraph (60-110 words) describing ONLY permanent physical traits: apparent age (must be an adult, 25 or older), gender presentation, ethnicity/skin tone, face shape, eyes (shape+color), eyebrows, nose, lips, hair (color, length, texture, style), build/height, distinguishing marks.",
    ),
  signatureOutfit: z.string().describe("Default outfit for the character sheet, 10-25 words"),
});

export async function draftIdentity(opts: {
  name: string;
  persona: Persona;
  lookDescription?: string;
}): Promise<{ identityBlock: string; signatureOutfit: string }> {
  const model = utilityModel();
  if (!model) {
    const base =
      opts.lookDescription?.trim() ||
      "an adult in their late twenties with an approachable face, warm brown eyes, shoulder-length dark brown wavy hair, light olive skin and an athletic build";
    return {
      identityBlock: `${opts.name}: ${base}. Adult, 25+ years old. Consistent facial features in every image.`,
      signatureOutfit: "a fitted cream knit sweater and simple silver stud earrings",
    };
  }

  const { object } = await generateObject({
    maxTokens: 800,
    model,
    schema: identitySchema,
    prompt: `You are the art director for an AI character platform. Write the canonical visual identity for this ORIGINAL character (never resemble a real or famous person).

Name: ${opts.name}
Personality: ${opts.persona.personality}
Backstory: ${opts.persona.backstory}
Creator's look notes: ${opts.lookDescription?.trim() || "(none — choose a distinctive, attractive, realistic look that fits the personality)"}

Rules: the character is an adult aged 25 or older; describe physical traits precisely and concretely so an image model reproduces the same face every time; no clothing in the identity block.`,
  });
  return object;
}

/**
 * Always appended (creator style blocks can't remove it). Image models render brand marks as
 * gibberish lettering, so clothing/props must be explicitly unbranded.
 */
export const NO_TEXT_RULE =
  "All clothing, hats and accessories are plain and unbranded: no logos, lettering, brand marks, patches or printed text anywhere in the image, no signs with writing, no watermark.";

/** Composes a structured prompt into FLUX.2-friendly natural language. */
export function composePrompt(p: StructuredPrompt, opts: { hasReferences: boolean }): string {
  const lead = opts.hasReferences
    ? "The same person as in the reference image(s): preserve their exact facial features, face shape, eye color, hairline, hair color and skin tone."
    : "";
  return [lead, `${p.shot}.`, `Subject: ${p.identity}`, p.outfit && `Wearing ${p.outfit}.`, p.action && `${p.action}.`, `Setting: ${p.scene}.`, `Camera: ${p.camera}.`, `Lighting: ${p.lighting}.`, `Style: ${p.style}.`, NO_TEXT_RULE]
    .filter(Boolean)
    .join(" ");
}

export function sheetPrompt(identity: string, style: string, outfit: string, shot: (typeof SHEET_SHOTS)[number]): StructuredPrompt {
  return {
    identity,
    shot: shot.shot,
    outfit,
    action: shot.action,
    scene: SHEET_SCENE,
    camera: shot.label === "full_body" ? "50mm lens, full figure in frame, eye level" : SHEET_CAMERA,
    lighting: SHEET_LIGHTING,
    style,
  };
}
