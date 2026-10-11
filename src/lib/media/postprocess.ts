import "server-only";
import sharp from "sharp";
import { falUpscale } from "./providers/fal";

/**
 * Post-processing for every generated image (playbook §5: rank → upscale → provenance → deliver).
 * 1. Optional 2x upscale (fal SeedVR2) — best-effort, never fails the job.
 * 2. Normalize to progressive JPEG and embed AI-provenance XMP (IPTC DigitalSourceType =
 *    trainedAlgorithmicMedia), which Google, Meta and Adobe read as "AI-generated".
 * 3. Optional C2PA Content Credentials when a signing certificate is configured (see c2pa.ts).
 */

export const IPTC_AI_SOURCE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";

function xmpPacket(model: string) {
  const esc = (v: string) => v.replace(/[<>&"]/g, "");
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" Iptc4xmpExt:DigitalSourceType="${IPTC_AI_SOURCE}" xmp:CreatorTool="SnowBots (${esc(model)})" photoshop:Credit="AI-generated with SnowBots"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">AI-generated image of a fictional character</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
}

export type FinalizedImage = {
  bytes: Uint8Array;
  mime: "image/jpeg";
  width?: number;
  height?: number;
  upscaled: boolean;
  provenance: string;
};

export async function finalizeImage(input: { bytes: Uint8Array; mime: string; model: string; upscale: boolean }): Promise<FinalizedImage> {
  let { bytes, mime } = input;
  let upscaled = false;

  if (input.upscale && mime !== "image/svg+xml") {
    try {
      const up = await falUpscale(bytes, mime);
      if (up) {
        bytes = up.bytes;
        mime = up.mime;
        upscaled = true;
      }
    } catch (err) {
      console.warn("[media] upscale failed; delivering original", err);
    }
  }

  const out = await sharp(Buffer.from(bytes), { density: 96 })
    .rotate()
    .jpeg({ quality: 90, mozjpeg: true, progressive: true })
    .withXmp(xmpPacket(input.model))
    .toBuffer({ resolveWithObject: true });

  let finalBytes: Uint8Array = new Uint8Array(out.data);
  let provenance = "xmp";
  const { signC2pa } = await import("./c2pa");
  const signed = await signC2pa(finalBytes, "image/jpeg", input.model);
  if (signed) {
    finalBytes = signed;
    provenance = "xmp+c2pa";
  }

  return { bytes: finalBytes, mime: "image/jpeg", width: out.info.width, height: out.info.height, upscaled, provenance };
}

/**
 * Irreversible blurred preview for the unlock paywall: downsample to a 24px thumbnail first
 * (destroys detail — a blur alone can sometimes be partially reversed), then scale back up and blur.
 */
export async function blurPreview(bytes: Uint8Array): Promise<Uint8Array> {
  const meta = await sharp(Buffer.from(bytes)).metadata();
  const width = 480;
  const height = meta.width && meta.height ? Math.round((meta.height / meta.width) * width) : 600;
  const tiny = await sharp(Buffer.from(bytes)).resize(24).toBuffer();
  const out = await sharp(tiny).resize(width, height, { fit: "fill", kernel: "cubic" }).blur(18).jpeg({ quality: 70 }).toBuffer();
  return new Uint8Array(out);
}
