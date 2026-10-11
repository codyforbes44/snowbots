import "server-only";
import { and, count, desc, eq, gte, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { MediaKind, MediaStatus } from "@/lib/db/schema";
import { emailConfigured } from "@/lib/email";
import { storageBackend } from "@/lib/media/storage";
import { matureReadiness } from "@/lib/safety/age";

const { users, bots, endUsers, messages, mediaAssets, auditLog, buildArtifacts, sessions } = schema;

// Callers (admin pages/routes) must already have passed requireAdmin/assertAdmin.

export async function overviewStats() {
  const db = await getDb();
  const since7d = new Date(Date.now() - 7 * 24 * 3600_000);
  const [[u], [b], [eu], [m], [m7], byStatus, [qa], [art], recentUsers, failed] = await Promise.all([
    db.select({ total: count(), admins: sql<number>`count(*) filter (where ${users.role} = 'admin')`, unverified: sql<number>`count(*) filter (where ${users.emailVerifiedAt} is null)`, disabled: sql<number>`count(*) filter (where ${users.status} = 'disabled')` }).from(users),
    db.select({ total: count(), published: sql<number>`count(*) filter (where ${bots.published})`, mature: sql<number>`count(*) filter (where ${bots.contentTier} = 'mature')`, unowned: sql<number>`count(*) filter (where ${bots.ownerId} is null)` }).from(bots),
    db.select({ n: count() }).from(endUsers),
    db.select({ n: count() }).from(messages),
    db.select({ n: count() }).from(messages).where(gte(messages.createdAt, since7d)),
    db.select({ status: mediaAssets.status, n: count() }).from(mediaAssets).groupBy(mediaAssets.status),
    db
      .select({
        graded: sql<number>`count(*) filter (where ${mediaAssets.qa} is not null)`,
        avgScore: sql<number | null>`avg((${mediaAssets.qa}->>'score')::numeric)`,
        avgIdentity: sql<number | null>`avg((${mediaAssets.qa}->>'identity')::numeric)`,
        passRate: sql<number | null>`avg(case when (${mediaAssets.qa}->>'pass')::boolean then 1 else 0 end) filter (where ${mediaAssets.qa} is not null)`,
      })
      .from(mediaAssets),
    db.select({ n: count() }).from(buildArtifacts),
    db.select({ id: users.id, email: users.email, role: users.role, createdAt: users.createdAt, verified: users.emailVerifiedAt }).from(users).orderBy(desc(users.createdAt)).limit(6),
    db.select({ id: mediaAssets.id, botId: mediaAssets.botId, kind: mediaAssets.kind, provider: mediaAssets.provider, error: mediaAssets.error, createdAt: mediaAssets.createdAt }).from(mediaAssets).where(eq(mediaAssets.status, "failed")).orderBy(desc(mediaAssets.createdAt)).limit(6),
  ]);
  const mediaByStatus = Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])) as Partial<Record<MediaStatus, number>>;
  return {
    users: { total: Number(u.total), admins: Number(u.admins), unverified: Number(u.unverified), disabled: Number(u.disabled) },
    bots: { total: Number(b.total), published: Number(b.published), mature: Number(b.mature), unowned: Number(b.unowned) },
    endUsers: Number(eu.n),
    messages: { total: Number(m.n), last7d: Number(m7.n) },
    mediaByStatus,
    qa: { graded: Number(qa.graded), avgScore: qa.avgScore == null ? null : Number(qa.avgScore), avgIdentity: qa.avgIdentity == null ? null : Number(qa.avgIdentity), passRate: qa.passRate == null ? null : Number(qa.passRate) },
    artifacts: Number(art.n),
    recentUsers,
    failed,
  };
}

/** What's configured on this server (presence only — never values). */
export function systemStatus() {
  const has = (k: string) => Boolean(process.env[k]);
  const mature = matureReadiness();
  return [
    { name: "Database", ok: has("DATABASE_URL"), detail: has("DATABASE_URL") ? "Postgres (Neon)" : "PGlite (local file)" },
    { name: "Storage", ok: storageBackend() !== "local", detail: storageBackend() },
    { name: "Email (Resend)", ok: emailConfigured(), detail: emailConfigured() ? process.env.EMAIL_FROM || "onboarding@resend.dev" : "not set — emails are logged to the server console" },
    { name: "Admin emails", ok: has("ADMIN_EMAILS"), detail: has("ADMIN_EMAILS") ? `${(process.env.ADMIN_EMAILS ?? "").split(",").filter(Boolean).length} address(es)` : "ADMIN_EMAILS not set" },
    { name: "Chat LLM (OpenRouter)", ok: has("OPENROUTER_API_KEY"), detail: has("OPENROUTER_API_KEY") ? "configured" : "mock replies" },
    { name: "Images (BFL FLUX/Kontext)", ok: has("BFL_API_KEY"), detail: has("BFL_API_KEY") ? "configured" : "mock images" },
    { name: "fal (LoRA, video, upscale)", ok: has("FAL_KEY"), detail: has("FAL_KEY") ? "configured" : "off" },
    { name: "xAI (video)", ok: has("XAI_API_KEY"), detail: has("XAI_API_KEY") ? "configured" : "off" },
    { name: "Firecrawl", ok: has("FIRECRAWL_API_KEY"), detail: has("FIRECRAWL_API_KEY") ? "configured" : "basic fetch" },
    { name: "Zernio (social)", ok: has("ZERNIO_API_KEY"), detail: has("ZERNIO_API_KEY") ? "configured" : "per-bot keys only" },
    { name: "ManyChat", ok: has("MANYCHAT_APP_SECRET") || has("MANYCHAT_API_KEY"), detail: has("MANYCHAT_APP_SECRET") ? "app configured" : "per-bot keys only" },
    { name: "Mature tier", ok: mature.ready, detail: mature.ready ? `age: ${mature.provider}` : "not ready (age provider + adult models)" },
  ];
}

export async function listUsers(q?: string) {
  const db = await getDb();
  const where = q ? or(ilike(users.email, `%${q}%`), ilike(users.name, `%${q}%`)) : undefined;
  const rows = await db
    .select({
      user: users,
      bots: sql<number>`(select count(*) from ${bots} where ${bots.ownerId} = ${users.id})`,
      sessions: sql<number>`(select count(*) from ${sessions} where ${sessions.userId} = ${users.id} and ${sessions.expiresAt} > now())`,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt))
    .limit(200);
  return rows.map((r) => ({ ...r.user, passwordHash: undefined, hasPassword: Boolean(r.user.passwordHash), bots: Number(r.bots), sessions: Number(r.sessions) }));
}

export async function listAllBots() {
  const db = await getDb();
  const rows = await db
    .select({
      bot: bots,
      ownerEmail: users.email,
      messages: sql<number>`(select count(*) from ${messages} m join conversations c on c.id = m.conversation_id where c.bot_id = ${bots.id})`,
      media: sql<number>`(select count(*) from ${mediaAssets} where ${mediaAssets.botId} = ${bots.id})`,
    })
    .from(bots)
    .leftJoin(users, eq(users.id, bots.ownerId))
    .orderBy(desc(bots.createdAt));
  return rows.map((r) => ({ ...r.bot, ownerEmail: r.ownerEmail, messages: Number(r.messages), media: Number(r.media) }));
}

export type MediaFilter = { status?: MediaStatus; kind?: MediaKind; botId?: string; provider?: string; page?: number };
export const MEDIA_PAGE = 48;

export async function listMedia(f: MediaFilter) {
  const db = await getDb();
  const conds: SQL[] = [];
  if (f.status) conds.push(eq(mediaAssets.status, f.status));
  if (f.kind) conds.push(eq(mediaAssets.kind, f.kind));
  if (f.botId) conds.push(eq(mediaAssets.botId, f.botId));
  if (f.provider) conds.push(f.provider === "none" ? isNull(mediaAssets.provider) : eq(mediaAssets.provider, f.provider));
  const where = conds.length ? and(...conds) : undefined;
  const page = Math.max(1, f.page ?? 1);
  const [rows, [{ n }], providers] = await Promise.all([
    db
      .select({ asset: mediaAssets, botName: bots.name })
      .from(mediaAssets)
      .leftJoin(bots, eq(bots.id, mediaAssets.botId))
      .where(where)
      .orderBy(desc(mediaAssets.createdAt))
      .limit(MEDIA_PAGE)
      .offset((page - 1) * MEDIA_PAGE),
    db.select({ n: count() }).from(mediaAssets).where(where),
    db.selectDistinct({ p: mediaAssets.provider }).from(mediaAssets),
  ]);
  return { rows: rows.map((r) => ({ ...r.asset, botName: r.botName })), total: Number(n), page, providers: providers.map((p) => p.p).filter(Boolean) as string[] };
}

export async function listArtifacts() {
  const db = await getDb();
  return db.select().from(buildArtifacts).orderBy(desc(buildArtifacts.producedAt), desc(buildArtifacts.createdAt));
}

export async function listAudit(limit = 200) {
  const db = await getDb();
  return db
    .select({ entry: auditLog, actorEmail: users.email })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .orderBy(desc(auditLog.createdAt))
    .limit(limit);
}
