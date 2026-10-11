// Idempotent seed for the Jessica Snow bot (slug `jessica`).
//
// Creates or updates: the bot row, a persona version (only when the persona changed), an
// inactive v2 character sheet (identity/style text only; no images are generated), and
// curated knowledge chunks. Safe to re-run.
//
// Local (PGlite; stop the dev server first, PGlite is single-process):
//   npx tsx --conditions=react-server scripts/seed-jessica.ts [--publish] [--owner=email] [--crawl]
// Production (Neon): see README "Jessica Snow bot".
//   npx tsx --conditions=react-server --env-file=.env.production.local scripts/seed-jessica.ts --publish --owner=you@example.com
//
// --publish     mark the bot published (public at /b/jessica). Default: leave as is (new bots start unpublished).
// --owner=EMAIL assign to that creator account (must exist). Default: unassigned (admins only).
// --crawl       also import jessicasnow.me / snowglo.me pages (Firecrawl when FIRECRAWL_API_KEY is set,
//               basic fetch otherwise). Pages that mention Los Angeles or the retired v1 look are skipped.
export {};

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

/** Key-order-insensitive JSON (Postgres jsonb reorders object keys). */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );

const CRAWL_URLS = [
  "https://jessicasnow.me",
  "https://jessicasnow.me/about",
  "https://jessicasnow.me/app",
  "https://jessicasnow.me/services",
  "https://snowglo.me",
];

async function main() {
  const { eq, and, desc } = await import("drizzle-orm");
  const { getDb, schema } = await import("@/lib/db");
  const { newId } = await import("@/lib/ids");
  const bots = await import("@/lib/services/bots");
  const { storeKnowledge } = await import("@/lib/knowledge/store");
  const J = await import("@/lib/personas/jessica");

  if (!J.JESSICA_PERSONA.backstory.includes("Dallas")) throw new Error("persona must place Jessica in Dallas");
  for (const re of J.JESSICA_RETIRED_LOOK) {
    if (re.test(J.JESSICA_IDENTITY_BLOCK)) throw new Error(`identity block contains retired look marker ${re}`);
  }

  const db = await getDb();
  let ownerId: string | null | undefined;
  const ownerEmail = opt("owner");
  if (ownerEmail) {
    const [u] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, ownerEmail.toLowerCase()));
    if (!u) throw new Error(`No user with email ${ownerEmail}; sign up first`);
    ownerId = u.id;
  }

  // 1. Bot + persona version
  let bot = await bots.getBotBySlug(J.JESSICA_SLUG);
  let botId: string;
  if (!bot) {
    botId = newId("bot");
    const versionId = newId("ver");
    await db.insert(schema.bots).values({
      id: botId,
      slug: J.JESSICA_SLUG,
      name: J.JESSICA_NAME,
      tagline: J.JESSICA_TAGLINE,
      theme: J.JESSICA_THEME,
      contentTier: "standard",
      published: flag("publish"),
      activeVersionId: versionId,
      ownerId: ownerId ?? null,
    });
    await db.insert(schema.botVersions).values({
      id: versionId,
      botId,
      version: 1,
      persona: J.JESSICA_PERSONA,
      modelPolicy: J.JESSICA_MODEL_POLICY,
      note: "Seed: Jessica Snow v2 (Florida → UF → Dallas)",
    });
    console.log(`created bot ${J.JESSICA_SLUG}`);
  } else {
    botId = bot.id;
    // SFW by default: age verification is mock-only, so the seed always resets to the standard tier.
    await bots.updateBotMeta(botId, {
      name: J.JESSICA_NAME,
      tagline: J.JESSICA_TAGLINE,
      theme: J.JESSICA_THEME,
      contentTier: "standard",
      ...(flag("publish") ? { published: true } : {}),
    });
    if (ownerId) await db.update(schema.bots).set({ ownerId }).where(eq(schema.bots.id, botId));
    const [active] = bot.activeVersionId
      ? await db.select().from(schema.botVersions).where(eq(schema.botVersions.id, bot.activeVersionId))
      : [];
    const same =
      active &&
      stable(active.persona) === stable(J.JESSICA_PERSONA) &&
      stable(active.modelPolicy) === stable(J.JESSICA_MODEL_POLICY);
    if (same) console.log("persona unchanged");
    else {
      await bots.saveNewVersion(botId, J.JESSICA_PERSONA, J.JESSICA_MODEL_POLICY, "Seed: Jessica Snow v2 (Florida → UF → Dallas)");
      console.log("saved new persona version");
    }
  }

  // 2. Character sheet (v2 look). Inactive until an anchor image is generated and approved in the Look page.
  const sheets = await db
    .select()
    .from(schema.characterSheets)
    .where(eq(schema.characterSheets.botId, botId))
    .orderBy(desc(schema.characterSheets.version));
  if (sheets.some((s) => s.identityBlock === J.JESSICA_IDENTITY_BLOCK && s.styleBlock === J.JESSICA_STYLE_BLOCK)) {
    console.log("character sheet v2 already present");
  } else {
    await db.insert(schema.characterSheets).values({
      id: newId("sheet"),
      botId,
      version: (sheets[0]?.version ?? 0) + 1,
      identityBlock: J.JESSICA_IDENTITY_BLOCK,
      styleBlock: J.JESSICA_STYLE_BLOCK,
      status: "awaiting_anchor",
      active: false,
    });
    console.log("added character sheet v2 (awaiting anchor)");
  }

  // 3. Knowledge (storeKnowledge replaces chunks per source URL → idempotent)
  for (const k of J.JESSICA_KNOWLEDGE) {
    const n = await storeKnowledge(botId, k.sourceUrl, k.title, k.text);
    console.log(`knowledge ${k.sourceUrl}: ${n} chunk(s)`);
  }

  if (flag("crawl")) {
    const { scrapeUrl } = await import("@/lib/knowledge/firecrawl");
    for (const url of CRAWL_URLS) {
      try {
        const page = await scrapeUrl(url);
        const hit = J.JESSICA_SCRAPE_SKIP.find((re) => re.test(page.markdown));
        if (hit) {
          // Make sure a previously imported copy doesn't linger.
          await db.delete(schema.botKnowledge).where(and(eq(schema.botKnowledge.botId, botId), eq(schema.botKnowledge.sourceUrl, url)));
          console.log(`SKIPPED ${url} (matches ${hit}; fix the page, then re-run --crawl)`);
          continue;
        }
        const n = await storeKnowledge(botId, url, page.title || url, page.markdown);
        console.log(`crawled ${url} via ${page.via}: ${n} chunk(s)`);
      } catch (e) {
        console.log(`crawl failed ${url}: ${(e as Error).message}`);
      }
    }
  }

  bot = await bots.getBotBySlug(J.JESSICA_SLUG);
  console.log(`done: ${bot?.slug} published=${bot?.published} tier=${bot?.contentTier}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
