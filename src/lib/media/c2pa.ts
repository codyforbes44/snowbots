import "server-only";
import fs from "node:fs";
import { IPTC_AI_SOURCE } from "./postprocess";

/**
 * C2PA Content Credentials (https://c2pa.org) via @contentauth/c2pa-node.
 *
 * Enabled only when a signing certificate is configured (production certs come from a C2PA-conformant CA):
 *   C2PA_CERT_PEM  – PEM cert chain (inline or file path), leaf first
 *   C2PA_KEY_PEM   – PEM private key (inline or file path)
 *   C2PA_ALG       – es256 (default) | es384 | ps256 | ed25519 ...
 *   C2PA_TSA_URL   – optional RFC 3161 timestamp authority
 * Without them, images still carry IPTC "trainedAlgorithmicMedia" XMP from postprocess.ts.
 */

const readPem = (v: string | undefined) => {
  if (!v) return null;
  if (v.includes("-----BEGIN")) return Buffer.from(v.replace(/\\n/g, "\n"));
  return fs.existsSync(v) ? fs.readFileSync(v) : null;
};

type C2paModule = typeof import("@contentauth/c2pa-node");
let mod: Promise<C2paModule | null> | null = null;
const loadModule = () =>
  (mod ??= import("@contentauth/c2pa-node").catch((err) => {
    console.warn("[c2pa] native module unavailable; skipping Content Credentials", err);
    return null;
  }));

export const c2paEnabled = () => Boolean(process.env.C2PA_CERT_PEM && process.env.C2PA_KEY_PEM);

/** Returns the signed asset, or null when C2PA is not configured/available. Never throws. */
export async function signC2pa(bytes: Uint8Array, mimeType: string, model: string): Promise<Uint8Array | null> {
  if (!c2paEnabled()) return null;
  try {
    const cert = readPem(process.env.C2PA_CERT_PEM);
    const key = readPem(process.env.C2PA_KEY_PEM);
    const c2pa = await loadModule();
    if (!cert || !key || !c2pa) return null;

    const builder = c2pa.Builder.withJson({
      claim_generator_info: [{ name: "SnowBots", version: "1.0" }],
      format: mimeType,
      title: "SnowBots AI image",
      assertions: [
        {
          label: "c2pa.actions",
          data: {
            actions: [
              {
                action: "c2pa.created",
                digitalSourceType: IPTC_AI_SOURCE,
                softwareAgent: { name: model },
              },
            ],
          },
        },
      ],
    } as Parameters<C2paModule["Builder"]["withJson"]>[0]);

    const signer = c2pa.LocalSigner.newSigner(
      cert,
      key,
      (process.env.C2PA_ALG ?? "es256") as Parameters<C2paModule["LocalSigner"]["newSigner"]>[2],
      process.env.C2PA_TSA_URL || undefined,
    );
    const output: { buffer: Buffer | null } = { buffer: null };
    builder.sign(signer, { buffer: Buffer.from(bytes), mimeType }, output);
    return output.buffer ? new Uint8Array(output.buffer) : null;
  } catch (err) {
    console.error("[c2pa] signing failed; delivering without Content Credentials", err);
    return null;
  }
}

/** Reads back the active manifest (used by tests / a future "verify" endpoint). */
export async function readC2pa(bytes: Uint8Array, mimeType: string) {
  const c2pa = await loadModule();
  if (!c2pa) return null;
  const reader = await c2pa.Reader.fromAsset({ buffer: Buffer.from(bytes), mimeType });
  return reader?.getActive() ?? null;
}
