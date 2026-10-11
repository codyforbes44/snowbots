"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { draftPersona, draftPersonaFromSource } from "@/lib/ai/persona-studio";
import { scrapeUrl, ScrapeError } from "@/lib/knowledge/firecrawl";
import { storeKnowledge } from "@/lib/knowledge/store";
import { track } from "@/lib/services/analytics";
import {
  activateVersion,
  addDomain,
  createBot,
  getBotById,
  removeDomain,
  saveNewVersion,
  updateBotMeta,
} from "@/lib/services/bots";
import { getCurrentUser } from "@/lib/auth/session";
import { assertBotScope, guardState } from "@/lib/auth/guards";

export type ActionState = { error?: string; ok?: string } | undefined;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export async function createBotFromIdea(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Please sign in again." };
  const idea = str(fd, "idea");
  if (idea.length < 8) return { error: "Describe your character in at least a few words." };
  if (idea.length > 400) return { error: "Keep the idea under 400 characters." };

  let id: string;
  try {
    const draft = await draftPersona(idea);
    id = await createBot({
      name: draft.name,
      tagline: draft.tagline,
      persona: draft.persona,
      theme: { primary: draft.primaryColor, background: "#0b1220" },
      ownerId: user.id,
    });
  } catch (err) {
    console.error("[dashboard] createBotFromIdea", err);
    return { error: "Couldn't generate a persona. Please try again." };
  }
  redirect(`/dashboard/bots/${id}`);
}

/** "Persona from URL": Firecrawl scrape → grounded persona draft → bot + knowledge base. */
export async function createBotFromUrl(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Please sign in again." };
  if (fd.get("consent") !== "on") return { error: "Confirm you own or have rights to use this website's content." };
  const notes = str(fd, "notes").slice(0, 300) || undefined;
  let id: string;
  try {
    const page = await scrapeUrl(str(fd, "url"));
    if (page.markdown.length < 80) return { error: "That page had too little readable text. Try your About page." };
    const draft = await draftPersonaFromSource({ ...page, notes });
    id = await createBot({
      name: draft.name,
      tagline: draft.tagline,
      persona: draft.persona,
      theme: { primary: draft.primaryColor, background: "#0b1220" },
      ownerId: user.id,
    });
    const chunks = await storeKnowledge(id, page.url, page.title, page.markdown);
    await track(id, null, "persona_imported", { mode: "persona", via: page.via, chunks });
  } catch (err) {
    if (err instanceof ScrapeError) return { error: err.message };
    console.error("[dashboard] createBotFromUrl", err);
    return { error: "Couldn't build a persona from that page. Please try again." };
  }
  redirect(`/dashboard/bots/${id}`);
}

const personaSchema = z.object({
  personality: z.string().min(1).max(2000),
  backstory: z.string().max(4000),
  speakingStyle: z.string().max(2000),
  greeting: z.string().min(1).max(500),
  exampleDialogue: z.string().max(4000),
  boundaries: z.string().max(2000),
});

export async function savePersona(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const bot = await getBotById(botId);
  if (!bot) return { error: "Bot not found." };

  const persona = personaSchema.safeParse({
    personality: str(fd, "personality"),
    backstory: str(fd, "backstory"),
    speakingStyle: str(fd, "speakingStyle"),
    greeting: str(fd, "greeting"),
    exampleDialogue: str(fd, "exampleDialogue"),
    boundaries: str(fd, "boundaries"),
  });
  if (!persona.success) return { error: "Personality and greeting are required; fields have length limits." };

  const tier = z.enum(["fast", "balanced", "premium"]).catch("balanced").parse(str(fd, "modelTier"));
  const temperature = Math.min(1.5, Math.max(0, Number(str(fd, "temperature")) || 0.8));

  await saveNewVersion(botId, persona.data, { tier, temperature }, str(fd, "note").slice(0, 200) || "Edited persona");
  revalidatePath(`/dashboard/bots/${botId}`);
  return { ok: "Saved as a new version." };
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export async function saveBranding(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const name = str(fd, "name");
  const primary = str(fd, "primary");
  const background = str(fd, "background");
  if (!name || name.length > 40) return { error: "Name is required (max 40 chars)." };
  if (!HEX.test(primary) || !HEX.test(background)) return { error: "Colors must be hex values like #38bdf8." };
  const avatarUrl = str(fd, "avatarUrl");
  if (avatarUrl && !/^(https:\/\/|\/api\/media\/)/.test(avatarUrl)) {
    return { error: "Avatar URL must start with https:// (or use Look & images to generate one)" };
  }

  await updateBotMeta(botId, {
    name,
    tagline: str(fd, "tagline").slice(0, 80),
    theme: { primary, background },
    avatarUrl: avatarUrl || null,
    published: fd.get("published") === "on",
  });
  revalidatePath(`/dashboard/bots/${botId}`);
  revalidatePath("/dashboard");
  return { ok: "Branding saved." };
}

/**
 * Content rating. Switching to Mature requires the tier to be fully configured (age provider +
 * adult-permitted models) and an explicit creator attestation; it also switches off every
 * SFW-only distribution channel (DMs, social autopilot).
 */
export async function setContentTierAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const tier = str(fd, "contentTier");
  if (tier !== "standard" && tier !== "mature") return { error: "Invalid rating." };
  if (tier === "mature") {
    const { matureReadiness } = await import("@/lib/safety/age");
    if (!matureReadiness().ready) return { error: "The Mature tier isn't configured on this server yet (age verification provider + adult-permitted models)." };
    if (fd.get("attest") !== "on") return { error: "Please confirm the character is a fictional adult (25+) and not based on a real person." };
    const { getDb, schema } = await import("@/lib/db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db.update(schema.botIntegrations).set({ enabled: false, updatedAt: new Date() }).where(eq(schema.botIntegrations.botId, botId));
  }
  await updateBotMeta(botId, { contentTier: tier });
  await track(botId, null, "content_tier_changed", { tier });
  revalidatePath(`/dashboard/bots/${botId}`);
  return { ok: tier === "mature" ? "Now Mature: visitors must verify their age; DMs and autopilot are off." : "Rating set to Standard." };
}

export async function rollbackVersion(botId: string, versionId: string) {
  await assertBotScope(botId);
  await activateVersion(botId, versionId);
  revalidatePath(`/dashboard/bots/${botId}`);
}

export async function addDomainAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  try {
    await addDomain(botId, str(fd, "hostname"));
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not add domain." };
  }
  revalidatePath(`/dashboard/bots/${botId}`);
  return { ok: "Domain added. Point a CNAME at your SnowBots host to activate." };
}

export async function removeDomainAction(botId: string, hostname: string) {
  await assertBotScope(botId);
  await removeDomain(botId, hostname);
  revalidatePath(`/dashboard/bots/${botId}`);
}
