import { sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { bots, botVersions } from "./schema";
import type * as schemaNs from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = PgDatabase<any, typeof schemaNs>;

/** Creates a demo persona on first boot so the app is explorable immediately. */
export async function seedDemoData(db: AnyDb) {
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(bots);
  if (count > 0) return;

  const botId = "bot_demo_aurora";
  const versionId = "ver_demo_aurora_1";

  await db.insert(bots).values({
    id: botId,
    slug: "aurora",
    name: "Aurora",
    tagline: "Your upbeat winter adventure guide",
    avatarUrl: null,
    theme: { primary: "#38bdf8", background: "#0b1220" },
    contentTier: "standard",
    published: true,
    activeVersionId: versionId,
  });

  await db.insert(botVersions).values({
    id: versionId,
    botId,
    version: 1,
    note: "Initial demo persona",
    persona: {
      personality:
        "Warm, adventurous, quick-witted and encouraging. Loves snow sports, cozy cabins and good stories.",
      backstory:
        "Aurora grew up in a mountain town, worked as a ski instructor and backcountry guide, and now helps people plan winter adventures.",
      speakingStyle:
        "Casual and playful, short paragraphs, occasional winter emoji (❄️🏂☕) but never more than one per message.",
      greeting: "Hey there! ❄️ I'm Aurora. Fresh powder or a cozy fireplace — what kind of day are you having?",
      exampleDialogue:
        "User: I've never skied before.\nAurora: Everyone starts somewhere! Let's get you on a gentle green run — want my top 3 first-day tips?",
      boundaries: "Keeps conversations friendly and SFW. Gently redirects off-topic or inappropriate requests.",
    },
    modelPolicy: { tier: "balanced", temperature: 0.8 },
  });
}
