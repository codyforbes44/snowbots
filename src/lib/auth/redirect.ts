/** Only same-site relative paths (blocks open redirects like //evil.com, /\evil.com or https://evil.com). */
export function safeNext(raw: string | null | undefined, fallback = "/dashboard") {
  const v = (raw ?? "").trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || /[\u0000-\u001f]/.test(v)) return fallback;
  return v;
}
