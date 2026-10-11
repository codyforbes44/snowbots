/**
 * Sliding/fixed-window rate limiter.
 *
 * - Production: Upstash Redis over its REST API when UPSTASH_REDIS_REST_URL and
 *   UPSTASH_REDIS_REST_TOKEN are set (shared across all serverless instances).
 * - Otherwise: in-memory sliding window (single instance only; fine for dev/tests).
 *
 * Fails open to the in-memory limiter if Redis is unreachable, so an Upstash outage
 * degrades protection instead of taking the app down.
 */
const buckets = new Map<string, number[]>();

type Opts = { limit: number; windowMs: number };

function memoryLimit(key: string, { limit, windowMs }: Opts): boolean {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);
  return true;
}

const upstash = () => {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
};

export const rateLimitBackend = () => (upstash() ? "upstash" : "memory");

/** Fixed window in Redis: INCR the window bucket, set its expiry on first hit. */
async function redisLimit(cfg: { url: string; token: string }, key: string, { limit, windowMs }: Opts): Promise<boolean> {
  const windowId = Math.floor(Date.now() / windowMs);
  const k = `rl:${key}:${windowId}`;
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify([
      ["INCR", k],
      ["PEXPIRE", k, String(windowMs), "NX"],
    ]),
    signal: AbortSignal.timeout(1500),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstash ${res.status}`);
  const out = (await res.json()) as { result?: unknown; error?: string }[];
  const n = Number(out[0]?.result);
  if (!Number.isFinite(n)) throw new Error("upstash bad reply");
  return n <= limit;
}

export async function rateLimit(key: string, opts: Opts): Promise<boolean> {
  const cfg = upstash();
  if (cfg) {
    try {
      return await redisLimit(cfg, key, opts);
    } catch (err) {
      console.warn("[rate-limit] Upstash unavailable, falling back to memory", (err as Error).message);
    }
  }
  return memoryLimit(key, opts);
}
