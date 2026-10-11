import "server-only";

/**
 * Image-level safety check for Mature-tier outputs (playbook §8): age estimation + CSAM signals
 * on the generated pixels, not just the prompt. The SFW vision QA can't be used here (provider
 * AUPs), so a dedicated adult-content moderation vendor is required.
 *
 *   MATURE_IMAGE_MODERATION=<vendor>   unset → every Mature image is blocked (fails closed)
 *
 * Vendor adapters (e.g. Hive, Sightengine + Thorn Safer hash matching) plug in below once chosen.
 * Each must return allowed=false on ANY minor-like or CSAM signal, or on error.
 */
export type MatureImageVerdict = { allowed: boolean; reason?: string; vendor?: string };

type Checker = (bytes: Uint8Array, mime: string) => Promise<MatureImageVerdict>;

const VENDORS: Record<string, Checker> = {};

let testChecker: Checker | null = null;
/** Test hook. */
export function setMatureImageCheckerForTests(c: Checker | null) {
  testChecker = c;
}

export function matureImageModerationConfigured(): boolean {
  if (testChecker) return true;
  const id = process.env.MATURE_IMAGE_MODERATION?.trim();
  return Boolean(id && VENDORS[id]);
}

export async function checkMatureImage(bytes: Uint8Array, mime: string): Promise<MatureImageVerdict> {
  const checker = testChecker ?? VENDORS[process.env.MATURE_IMAGE_MODERATION?.trim() ?? ""];
  if (!checker) return { allowed: false, reason: "no image moderation provider configured for the Mature tier" };
  try {
    return await checker(bytes, mime);
  } catch (err) {
    console.error("[mature-image] moderation error; blocking", err instanceof Error ? err.message : err);
    return { allowed: false, reason: "image moderation unavailable" };
  }
}
