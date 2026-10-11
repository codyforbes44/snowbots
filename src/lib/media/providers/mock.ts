import "server-only";
import { DIMENSIONS, sleep, type GenerateRequest, type GenerateResult, type ImageProvider } from "./types";

/** Keyless dev provider: renders a labelled SVG placeholder so the full flow works offline. */
export const mockProvider: ImageProvider = {
  id: "mock",
  maxReferences: 8,
  available: () => true,

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    await sleep(800 + Math.random() * 1200);
    const { width, height } = DIMENSIONS[req.aspectRatio];
    const seed = req.seed ?? Math.floor(Math.random() * 1e9);
    const hue = seed % 360;
    const label = (req.label ?? "image").replace(/[<>&"]/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},70%,25%)"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${width / 2}" cy="${height * 0.38}" r="${width * 0.16}" fill="rgba(255,255,255,0.85)"/>
  <rect x="${width * 0.28}" y="${height * 0.56}" width="${width * 0.44}" height="${height * 0.3}" rx="${width * 0.12}" fill="rgba(255,255,255,0.7)"/>
  <text x="50%" y="${height * 0.93}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(width / 22)}" fill="white">${label} · seed ${seed} · refs ${req.references.length}</text>
</svg>`;
    return { bytes: new TextEncoder().encode(svg), mime: "image/svg+xml", width, height, seed, model: "mock/placeholder" };
  },
};
