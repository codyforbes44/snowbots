import "server-only";

/**
 * Firecrawl v2 scrape (https://docs.firecrawl.dev): POST /v2/scrape { url, formats: ["markdown"] }
 *   → { success, data: { markdown, metadata: { title, description, ... } } }
 * Without FIRECRAWL_API_KEY a basic built-in fetch + HTML-to-text fallback is used (no JS rendering,
 * no anti-bot handling) so the feature still works in dev.
 *
 * Policy: text only — never ingest photos of real people for persona creation.
 */
export type ScrapeResult = { url: string; title: string; description: string; markdown: string; via: "firecrawl" | "basic" };

const MAX_CHARS = 60_000;
const BASE = () => process.env.FIRECRAWL_API_BASE ?? "https://api.firecrawl.dev";
export const firecrawlEnabled = () => Boolean(process.env.FIRECRAWL_API_KEY);

export class ScrapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScrapeError";
  }
}

/** Public http(s) URLs only (blocks obvious SSRF targets for the built-in fetcher). */
export function validatePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ScrapeError("Enter a full URL, e.g. https://example.com");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ScrapeError("Only http(s) URLs are supported.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateHost =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "::1" ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host) ||
    !host.includes(".");
  if (privateHost) throw new ScrapeError("That address isn't publicly reachable.");
  return url;
}

export async function scrapeUrl(raw: string): Promise<ScrapeResult> {
  const url = validatePublicUrl(raw);
  return firecrawlEnabled() ? scrapeWithFirecrawl(url) : scrapeBasic(url);
}

async function scrapeWithFirecrawl(url: URL): Promise<ScrapeResult> {
  const res = await fetch(`${BASE()}/v2/scrape`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url: url.toString(), formats: ["markdown"], onlyMainContent: true, blockAds: true }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = (await res.json().catch(() => null)) as {
    success?: boolean;
    error?: string;
    data?: { markdown?: string; metadata?: { title?: string; description?: string; ogTitle?: string; ogDescription?: string } };
  } | null;
  if (!res.ok || !body?.success || !body.data?.markdown) {
    throw new ScrapeError(`Couldn't read that page (${body?.error ?? `Firecrawl ${res.status}`}).`);
  }
  const md = body.data.metadata ?? {};
  return {
    url: url.toString(),
    title: (md.title ?? md.ogTitle ?? url.hostname).slice(0, 200),
    description: (md.description ?? md.ogDescription ?? "").slice(0, 500),
    markdown: stripImages(body.data.markdown).slice(0, MAX_CHARS),
    via: "firecrawl",
  };
}

async function scrapeBasic(url: URL): Promise<ScrapeResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": "SnowBotsPersonaImporter/1.0 (+https://snowbots.ai)", Accept: "text/html,text/plain" },
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ScrapeError("Couldn't reach that page.");
  }
  if (!res.ok) throw new ScrapeError(`That page returned ${res.status}.`);
  const html = (await res.text()).slice(0, 2_000_000);
  const pick = (re: RegExp) => decode(html.match(re)?.[1] ?? "").trim();
  return {
    url: url.toString(),
    title: (pick(/<title[^>]*>([\s\S]*?)<\/title>/i) || url.hostname).slice(0, 200),
    description: pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i).slice(0, 500),
    markdown: htmlToText(html).slice(0, MAX_CHARS),
    via: "basic",
  };
}

const stripImages = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, "");

function decode(s: string) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

export function htmlToText(html: string): string {
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${"#".repeat(Number(n))} `)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, " ");
  return decode(body)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}
