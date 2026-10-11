import { customAlphabet } from "nanoid";

const alpha = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 16);

/** Prefixed, URL-safe IDs, e.g. `bot_k3j2...`. */
export const newId = (prefix: string) => `${prefix}_${alpha()}`;

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_-]+/g, "-")
      .slice(0, 40) || "bot"
  );
}
