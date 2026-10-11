/**
 * Imports images/videos produced while building SnowBots into the admin "Build images" gallery.
 *
 *   npx tsx scripts/import-build-media.ts --target https://snowbots.vercel.app [--dry-run]
 *
 * Sources: provider smoke tests (.data/smoke), the local dev server (.data/media) and every test
 * suite's media dir (.data/test-media*). Prompt/provider/QA metadata is read from a *copy* of the
 * matching PGlite database, so it works while the dev server holds the lock.
 * Requires BUILD_IMPORT_SECRET in .env.local and on the target deployment.
 * Files > 4 MB are uploaded straight to storage (Vercel Blob via BLOB_READ_WRITE_TOKEN, or the
 * local media dir for a localhost target) and registered by key.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { signImport } from "../src/lib/admin/import-sig";

export {};

loadEnvConfig(process.cwd());

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const TARGET = (flag("--target") ?? "http://localhost:3000").replace(/\/$/, "");
const DRY = args.includes("--dry-run");
const SECRET = process.env.BUILD_IMPORT_SECRET ?? "";
const LOCAL_TARGET = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(TARGET);
const DIRECT_LIMIT = 4_000_000;

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".mp4": "video/mp4" };

type Source = { dir: string; db?: string; name: string };
const SOURCES: Source[] = [
  { dir: ".data/smoke", name: "Provider smoke tests (real API output)" },
  { dir: ".data/media", db: ".data/pglite", name: "Local dev server" },
  { dir: ".data/test-media", db: ".data/test-pglite", name: "Test suite · character sheet" },
  { dir: ".data/test-media-photo", db: ".data/test-pglite-photo", name: "Test suite · chat photos" },
  { dir: ".data/test-media-qa", db: ".data/test-pglite-qa", name: "Test suite · QA / face match / best-of-N" },
  { dir: ".data/test-media-c", db: ".data/test-pglite-c", name: "Test suite · phase C (LoRA, edits)" },
  { dir: ".data/test-media-d", db: ".data/test-pglite-d", name: "Test suite · phase D (channels, video)" },
  { dir: ".data/test-media-e", db: ".data/test-pglite-e", name: "Test suite · phase E" },
  { dir: ".data/test-media-age", db: ".data/test-pglite-age", name: "Test suite · age gating" },
];

const SMOKE_LABELS: Record<string, string> = {
  "bfl.jpg": "BFL FLUX: text-to-image smoke test",
  "kontext-beach.jpg": "FLUX Kontext edit: same character, now at the beach",
  "fal.mp4": "fal: image-to-video smoke test",
  "xai.mp4": "xAI: video smoke test",
};

type AssetRow = Record<string, unknown>;

async function exists(p: string) {
  return fs.stat(p).then(() => true, () => false);
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full)));
    else if (MIME[path.extname(e.name).toLowerCase()]) out.push(full);
  }
  return out;
}

/** Reads media_assets from a temp copy of a PGlite dir (never touches the original). */
async function loadAssets(dbDir?: string): Promise<Map<string, AssetRow & { _preview?: boolean }>> {
  const map = new Map<string, AssetRow & { _preview?: boolean }>();
  if (!dbDir || !(await exists(dbDir))) return map;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sb-import-"));
  try {
    await fs.cp(dbDir, tmp, { recursive: true });
    await fs.rm(path.join(tmp, "postmaster.pid"), { force: true });
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite(tmp);
    try {
      const res = await pg.query<AssetRow>("select * from media_assets");
      for (const r of res.rows) {
        if (typeof r.storage_key === "string") map.set(r.storage_key, r);
        if (typeof r.preview_key === "string") map.set(r.preview_key, { ...r, _preview: true });
      }
    } catch (err) {
      console.warn(`  (no media_assets in ${dbDir}: ${(err as Error).message})`);
    } finally {
      await pg.close();
    }
  } catch (err) {
    console.warn(`  (couldn't read ${dbDir}: ${(err as Error).message})`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  return map;
}

async function post(metaObj: Record<string, unknown>, body: Uint8Array, check = false) {
  const ts = String(Math.floor(Date.now() / 1000));
  const meta = Buffer.from(JSON.stringify(metaObj)).toString("base64url");
  const res = await fetch(`${TARGET}/api/admin/artifacts/import`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-sb-ts": ts,
      "x-sb-meta": meta,
      "x-sb-sig": signImport(SECRET, ts, meta, body),
      ...(check ? { "x-sb-check": "1" } : {}),
    },
    body: body as BodyInit,
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`${res.status} ${json.error ?? res.statusText}`);
  return json;
}

async function uploadDirect(key: string, bytes: Uint8Array, mime: string) {
  if (LOCAL_TARGET) {
    const full = path.resolve(process.env.MEDIA_DIR ?? "./.data/media", key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, bytes);
    return;
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("file > 4 MB needs BLOB_READ_WRITE_TOKEN for a direct upload");
  const { put } = await import("@vercel/blob");
  await put(key, Buffer.from(bytes), { access: "private", contentType: mime, addRandomSuffix: false, allowOverwrite: true, token });
}

async function main() {
  if (!SECRET || SECRET.length < 32) throw new Error("Set BUILD_IMPORT_SECRET (32+ chars) in .env.local and on the target.");
  console.log(`Importing build media → ${TARGET}${DRY ? " (dry run)" : ""}`);
  const totals = { imported: 0, skipped: 0, failed: 0 };

  for (const src of SOURCES) {
    if (!(await exists(src.dir))) continue;
    const files = await walk(src.dir);
    if (!files.length) continue;
    console.log(`\n${src.name}: ${files.length} file(s)`);
    const assets = await loadAssets(src.db);

    for (const file of files) {
      const rel = path.relative(src.dir, file).split(path.sep).join("/");
      const sourceKey = path.relative(process.cwd(), file).split(path.sep).join("/");
      const ext = path.extname(file).toLowerCase();
      const mimeType = MIME[ext];
      const stat = await fs.stat(file);
      const a = assets.get(rel);
      const qa = a?.qa as Record<string, unknown> | null | undefined;
      const label = SMOKE_LABELS[path.basename(file)] ??
        (a ? [a.kind, a.label, a._preview ? "(blurred preview)" : ""].filter(Boolean).join(" · ") : rel);
      const meta: Record<string, unknown> = {
        sourceKey,
        source: src.name,
        label,
        mimeType,
        width: typeof a?.width === "number" ? a.width : undefined,
        height: typeof a?.height === "number" ? a.height : undefined,
        producedAt: (a?.completed_at ?? a?.created_at ?? stat.mtime) instanceof Date ? ((a?.completed_at ?? a?.created_at ?? stat.mtime) as Date).toISOString() : stat.mtime.toISOString(),
        meta: {
          path: rel,
          ...(a
            ? {
                assetId: a.id,
                botId: a.bot_id,
                kind: a.kind,
                provider: a.provider,
                model: a.model,
                status: a.status,
                prompt: a.prompt_text,
                private: rel.startsWith("private/"),
                preview: Boolean(a._preview),
                ...(qa ? { qa: { score: qa.score, pass: qa.pass, identity: qa.identity, sameIdentity: qa.sameIdentity, tries: qa.tries, issues: qa.issues } } : {}),
              }
            : {}),
        },
      };
      if (DRY) {
        console.log(`  · ${sourceKey} (${Math.round(stat.size / 1024)} KB) ${label}`);
        continue;
      }
      try {
        const empty = new Uint8Array();
        const chk = await post(meta, empty, true);
        if (chk.skipped) {
          totals.skipped++;
          console.log(`  = ${sourceKey} (already imported)`);
          continue;
        }
        const bytes = new Uint8Array(await fs.readFile(file));
        let res;
        if (bytes.byteLength > DIRECT_LIMIT) {
          const storageKey = `build-artifacts/direct/${sourceKey.replace(/[^\w.-]+/g, "_")}`;
          await uploadDirect(storageKey, bytes, mimeType);
          res = await post({ ...meta, storageKey }, empty);
        } else {
          res = await post(meta, bytes);
        }
        totals[res.skipped ? "skipped" : "imported"]++;
        console.log(`  + ${sourceKey}`);
      } catch (err) {
        totals.failed++;
        console.error(`  ✗ ${sourceKey}: ${(err as Error).message}`);
      }
    }
  }
  console.log(`\nDone: ${totals.imported} imported, ${totals.skipped} already there, ${totals.failed} failed.`);
  if (totals.failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
