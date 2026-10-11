import "server-only";
import type { ZernioAccount } from "@/lib/db/schema";

/**
 * Zernio unified social API (https://docs.zernio.com), Bearer auth.
 *   POST /v1/posts { content, mediaItems:[{type,url}], platforms:[{platform,accountId}], scheduledFor, timezone }
 *   GET  /v1/accounts
 * Media URLs must be publicly reachable (R2 public bucket or a public NEXT_PUBLIC_APP_URL).
 */
const BASE = () => (process.env.ZERNIO_API_BASE ?? "https://zernio.com/api/v1").replace(/\/$/, "");

export class ZernioError extends Error {
  constructor(
    public status: number,
    body: string,
  ) {
    super(`Zernio ${status}: ${body.slice(0, 300)}`);
    this.name = "ZernioError";
  }
}

async function call<T>(apiKey: string, path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
  const res = await fetch(`${BASE()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ZernioError(res.status, text);
  return (text ? JSON.parse(text) : {}) as T;
}

export type ZernioPostInput = {
  content: string;
  mediaItems: { type: "image" | "video"; url: string }[];
  platforms: ZernioAccount[];
  /** Local wall-clock time "YYYY-MM-DDTHH:mm:00" interpreted in `timezone`. */
  scheduledFor: string;
  timezone: string;
};

export async function zernioCreatePost(apiKey: string, input: ZernioPostInput, idempotencyKey: string): Promise<{ id: string }> {
  const out = await call<{ post?: { _id?: string; id?: string }; _id?: string; id?: string }>(apiKey, "/posts", {
    method: "POST",
    body: JSON.stringify(input),
    idempotencyKey,
  });
  const id = out.post?._id ?? out.post?.id ?? out._id ?? out.id;
  if (!id) throw new Error("Zernio returned no post id");
  return { id };
}

export type ZernioAccountInfo = ZernioAccount & { username?: string };

export async function zernioListAccounts(apiKey: string): Promise<ZernioAccountInfo[]> {
  const out = await call<{ accounts?: Record<string, unknown>[] } | Record<string, unknown>[]>(apiKey, "/accounts");
  const list = Array.isArray(out) ? out : (out.accounts ?? []);
  return list
    .map((a) => ({
      platform: String(a.platform ?? ""),
      accountId: String(a._id ?? a.id ?? a.accountId ?? ""),
      username: (a.username ?? a.name ?? a.displayName) as string | undefined,
    }))
    .filter((a) => a.platform && a.accountId);
}
