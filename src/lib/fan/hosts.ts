import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

/**
 * Host validation for fan magic links. Links are built from the request host so they open on the
 * domain the fan is using (app host or a creator custom domain), but ONLY when that host is known:
 * APP_HOSTS, NEXT_PUBLIC_APP_URL, this Vercel deployment's own URLs, or a verified custom domain.
 * Anything else (spoofed Host / X-Forwarded-Host) falls back to NEXT_PUBLIC_APP_URL.
 */
const clean = (h: string | null | undefined) => (h ?? "").trim().toLowerCase().replace(/\.$/, "");
const LOCAL = new Set(["localhost", "127.0.0.1"]);

export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

function staticHosts(): string[] {
  const list = (process.env.APP_HOSTS ?? "localhost,127.0.0.1").split(",").map(clean).filter(Boolean);
  for (const v of [appBaseUrl(), process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (!v) continue;
    try {
      list.push(clean(new URL(v.includes("://") ? v : `https://${v}`).host));
    } catch {
      /* ignore malformed */
    }
  }
  return list;
}

/** `host` may include a port (dev). Returns the trusted base URL for links, or null. */
export async function trustedBaseForHost(hostHeader: string | null | undefined): Promise<string | null> {
  const host = clean(hostHeader);
  if (!host || !/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  const name = host.split(":")[0];
  const local = LOCAL.has(name);
  if (host.includes(":") && !local) return null; // ports only for local dev
  let ok = staticHosts().some((h) => h === host || h.split(":")[0] === name);
  if (!ok) {
    const db = await getDb();
    const [d] = await db
      .select({ h: schema.domains.hostname })
      .from(schema.domains)
      .where(and(eq(schema.domains.hostname, name), eq(schema.domains.verified, true)));
    ok = Boolean(d);
  }
  if (!ok) return null;
  return `${local ? "http" : "https"}://${host}`;
}

/** Trusted base for this host, else the canonical app URL. */
export async function linkBaseForHost(hostHeader: string | null | undefined): Promise<string> {
  return (await trustedBaseForHost(hostHeader)) ?? appBaseUrl();
}
