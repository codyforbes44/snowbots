import { createHash, createHmac } from "node:crypto";

/** Shared by /api/admin/artifacts/import and scripts/import-build-media.ts. */
export function signImport(secret: string, ts: string, metaB64: string, body: Uint8Array) {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  return createHmac("sha256", secret).update(`${ts}\n${metaB64}\n${bodyHash}`).digest("hex");
}
