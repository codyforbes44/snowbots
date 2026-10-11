import "server-only";
import { desc, eq, max, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { ContentTier, ModelPolicy, Persona, Theme } from "@/lib/db/schema";
import { newId, slugify } from "@/lib/ids";

const { bots, botVersions, domains } = schema;

export type BotWithVersion = typeof bots.$inferSelect & {
  version: typeof botVersions.$inferSelect;
};

async function attachActiveVersion(bot: typeof bots.$inferSelect | undefined): Promise<BotWithVersion | null> {
  if (!bot?.activeVersionId) return null;
  const db = await getDb();
  const [version] = await db.select().from(botVersions).where(eq(botVersions.id, bot.activeVersionId));
  return version ? { ...bot, version } : null;
}

export async function getBotById(id: string) {
  const db = await getDb();
  const [bot] = await db.select().from(bots).where(eq(bots.id, id));
  return attachActiveVersion(bot);
}

export async function getBotBySlug(slug: string) {
  const db = await getDb();
  const [bot] = await db.select().from(bots).where(eq(bots.slug, slug));
  return attachActiveVersion(bot);
}

export async function getBotByHostname(hostname: string) {
  const db = await getDb();
  const [d] = await db.select().from(domains).where(eq(domains.hostname, hostname.toLowerCase()));
  return d ? getBotById(d.botId) : null;
}

/** All bots (admin) or only those owned by `ownerId` (creators). */
export async function listBots(opts: { ownerId?: string } = {}) {
  const db = await getDb();
  const q = db.select().from(bots);
  return (opts.ownerId ? q.where(eq(bots.ownerId, opts.ownerId)) : q).orderBy(desc(bots.createdAt));
}

async function uniqueSlug(base: string) {
  const db = await getDb();
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: bots.id }).from(bots).where(eq(bots.slug, candidate));
    if (!hit) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}

export async function createBot(input: {
  name: string;
  tagline: string;
  persona: Persona;
  theme?: Theme;
  contentTier?: ContentTier;
  modelPolicy?: ModelPolicy;
  ownerId?: string | null;
}) {
  const db = await getDb();
  const id = newId("bot");
  const versionId = newId("ver");
  await db.insert(bots).values({
    id,
    slug: await uniqueSlug(input.name),
    name: input.name,
    tagline: input.tagline,
    theme: input.theme ?? { primary: "#38bdf8", background: "#0b1220" },
    contentTier: input.contentTier ?? "standard",
    activeVersionId: versionId,
    ownerId: input.ownerId ?? null,
  });
  await db.insert(botVersions).values({
    id: versionId,
    botId: id,
    version: 1,
    persona: input.persona,
    modelPolicy: input.modelPolicy ?? { tier: "balanced", temperature: 0.8 },
    note: "Initial version",
  });
  return id;
}

export async function updateBotMeta(
  id: string,
  patch: Partial<Pick<typeof bots.$inferInsert, "name" | "tagline" | "theme" | "contentTier" | "published" | "avatarUrl" | "photoPricing">>,
) {
  const db = await getDb();
  await db.update(bots).set(patch).where(eq(bots.id, id));
}

/** Persona edits are immutable versions; the bot points at the active one. */
export async function saveNewVersion(botId: string, persona: Persona, modelPolicy: ModelPolicy, note: string) {
  const db = await getDb();
  const [{ latest }] = await db
    .select({ latest: max(botVersions.version) })
    .from(botVersions)
    .where(eq(botVersions.botId, botId));
  const id = newId("ver");
  await db.insert(botVersions).values({
    id,
    botId,
    version: (latest ?? 0) + 1,
    persona,
    modelPolicy,
    note,
  });
  await db.update(bots).set({ activeVersionId: id }).where(eq(bots.id, botId));
  return id;
}

export async function listVersions(botId: string) {
  const db = await getDb();
  return db.select().from(botVersions).where(eq(botVersions.botId, botId)).orderBy(desc(botVersions.version));
}

export async function activateVersion(botId: string, versionId: string) {
  const db = await getDb();
  const [v] = await db.select().from(botVersions).where(eq(botVersions.id, versionId));
  if (!v || v.botId !== botId) throw new Error("Version not found for bot");
  await db.update(bots).set({ activeVersionId: versionId }).where(eq(bots.id, botId));
}

export async function listDomains(botId: string) {
  const db = await getDb();
  return db.select().from(domains).where(eq(domains.botId, botId));
}

const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export async function addDomain(botId: string, hostname: string) {
  const host = hostname.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!HOSTNAME_RE.test(host)) throw new Error("Invalid hostname");
  const db = await getDb();
  // Phase 1: verification is manual (CNAME check). Production: Cloudflare for SaaS custom hostnames API.
  await db
    .insert(domains)
    .values({ hostname: host, botId, verified: false })
    .onConflictDoUpdate({ target: domains.hostname, set: { botId } });
}

export async function removeDomain(botId: string, hostname: string) {
  const db = await getDb();
  await db.delete(domains).where(sql`${domains.hostname} = ${hostname} AND ${domains.botId} = ${botId}`);
}
