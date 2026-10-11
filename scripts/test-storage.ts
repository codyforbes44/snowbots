/**
 * Storage backend selection (always) + live Vercel Blob round trip (opt-in: STORAGE_LIVE=1,
 * needs BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID+VERCEL_OIDC_TOKEN). Live test writes one tiny
 * object under _healthcheck/ and deletes it.
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import assert from "node:assert/strict";
import { storageBackend } from "../src/lib/media/storage";

export {};

function selection() {
  assert.equal(storageBackend({}), "local");
  // A pulled Blob token must NOT switch local dev off disk.
  assert.equal(storageBackend({ BLOB_READ_WRITE_TOKEN: "x" }), "local");
  assert.equal(storageBackend({ VERCEL: "1", BLOB_READ_WRITE_TOKEN: "x" }), "blob");
  assert.equal(storageBackend({ VERCEL: "1", BLOB_STORE_ID: "store_x" }), "blob");
  assert.equal(storageBackend({ VERCEL: "1" }), "local");
  assert.equal(
    storageBackend({ VERCEL: "1", BLOB_STORE_ID: "s", R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "k", R2_BUCKET: "b" }),
    "r2",
  );
  assert.equal(storageBackend({ MEDIA_STORAGE: "blob" }), "blob");
  assert.equal(storageBackend({ MEDIA_STORAGE: "LOCAL", VERCEL: "1", BLOB_STORE_ID: "s" }), "local");
  console.log("✓ storage backend selection");
}

async function live() {
  if (process.env.STORAGE_LIVE !== "1") {
    console.log("· live Blob round trip skipped (set STORAGE_LIVE=1)");
    return;
  }
  process.env.MEDIA_STORAGE = "blob";
  const { storage } = await import("../src/lib/media/storage");
  const { del, head } = await import("@vercel/blob");
  const key = `_healthcheck/${Date.now()}.txt`;
  const bytes = new TextEncoder().encode("snowbots-blob-ok");
  const s = storage();
  await s.put(key, bytes, "text/plain");
  await s.put(key, bytes, "text/plain"); // overwrite must be allowed (job retries)
  const got = await s.get(key);
  assert.ok(got, "object readable");
  assert.equal(new TextDecoder().decode(got.body), "snowbots-blob-ok");
  assert.match(got.contentType, /text\/plain/);
  assert.equal(await s.get(`_healthcheck/missing-${Date.now()}.txt`), null);
  // Private store: the raw URL must not be publicly fetchable.
  const meta = await head(key);
  const anon = await fetch(meta.url);
  assert.ok(anon.status === 401 || anon.status === 403 || anon.status === 404, `anonymous read blocked (got ${anon.status})`);
  await del(key);
  console.log("✓ live Blob round trip (private, overwrite, missing→null, anon blocked)");
}

async function main() {
  selection();
  await live();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
