import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { IntegrationProvider, ManychatConfig, ZernioConfig } from "@/lib/db/schema";
import { randomSecret } from "@/lib/security";

const { botIntegrations } = schema;

type ConfigFor<P extends IntegrationProvider> = P extends "manychat" ? ManychatConfig : ZernioConfig;

export const DEFAULT_CONFIG: { manychat: ManychatConfig; zernio: ZernioConfig } = {
  manychat: { contentType: "instagram" },
  zernio: { accounts: [], postsPerWeek: 3, postHour: 18, timezone: "America/New_York", approvalMode: true },
};

export type Integration<P extends IntegrationProvider> = {
  botId: string;
  provider: P;
  enabled: boolean;
  secret: string | null;
  config: ConfigFor<P>;
};

export async function getIntegration<P extends IntegrationProvider>(botId: string, provider: P): Promise<Integration<P>> {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(botIntegrations)
    .where(and(eq(botIntegrations.botId, botId), eq(botIntegrations.provider, provider)));
  return {
    botId,
    provider,
    enabled: row?.enabled ?? false,
    secret: row?.secret ?? null,
    config: { ...DEFAULT_CONFIG[provider], ...(row?.config ?? {}) } as ConfigFor<P>,
  };
}

export async function saveIntegration<P extends IntegrationProvider>(
  botId: string,
  provider: P,
  patch: { enabled?: boolean; config?: Partial<ConfigFor<P>>; rotateSecret?: boolean },
): Promise<Integration<P>> {
  const current = await getIntegration(botId, provider);
  const next = {
    enabled: patch.enabled ?? current.enabled,
    config: { ...current.config, ...(patch.config ?? {}) },
    secret: patch.rotateSecret || !current.secret ? randomSecret() : current.secret,
  };
  const db = await getDb();
  await db
    .insert(botIntegrations)
    .values({ botId, provider, enabled: next.enabled, secret: next.secret, config: next.config as Record<string, unknown> })
    .onConflictDoUpdate({
      target: [botIntegrations.botId, botIntegrations.provider],
      set: { enabled: next.enabled, secret: next.secret, config: next.config as Record<string, unknown>, updatedAt: new Date() },
    });
  return { botId, provider, ...next } as Integration<P>;
}

export async function listEnabledIntegrations(provider: IntegrationProvider) {
  const db = await getDb();
  return db
    .select({ botId: botIntegrations.botId })
    .from(botIntegrations)
    .where(and(eq(botIntegrations.provider, provider), eq(botIntegrations.enabled, true)));
}
