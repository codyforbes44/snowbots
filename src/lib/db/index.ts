import "server-only";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { BOOTSTRAP_SQL } from "./bootstrap";
import { seedDemoData } from "./seed";

type DB = ReturnType<typeof drizzlePglite<typeof schema>>;

type Holder = { db: DB; ready: Promise<void> };
const g = globalThis as unknown as { __snowbotsDb?: Holder };

function create(): Holder {
  const raw = process.env.DATABASE_URL;
  // Neon URLs carry libpq-only `channel_binding=require`; postgres.js would send it as a server
  // parameter and fail. TLS is still enforced by sslmode=require.
  const url = raw?.replace(/([?&])channel_binding=[^&]*&?/, "$1").replace(/[?&]$/, "");
  if (url) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const postgres = require("postgres") as typeof import("postgres");
    // Serverless (Vercel): small per-instance pools against Neon's pooled (PgBouncer) endpoint.
    const max = Number(process.env.DB_POOL_MAX ?? (process.env.VERCEL ? 3 : 10));
    const client = postgres(url, { prepare: false, max, idle_timeout: 20 });
    const db = drizzlePostgres(client, { schema }) as unknown as DB;
    const ready = client.unsafe(BOOTSTRAP_SQL).then(() => seedDemoData(db));
    return { db, ready };
  }

  // Embedded Postgres (WASM) for zero-config local development.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PGlite } = require("@electric-sql/pglite") as typeof import("@electric-sql/pglite");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = process.env.PGLITE_DIR ?? "./.data/pglite";
  fs.mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  const ready = client.exec(BOOTSTRAP_SQL).then(() => seedDemoData(db));
  return { db, ready };
}

function holder(): Holder {
  if (!g.__snowbotsDb) {
    const h = create();
    // Don't cache a failed init; the next request retries.
    h.ready.catch(() => {
      if (g.__snowbotsDb === h) g.__snowbotsDb = undefined;
    });
    g.__snowbotsDb = h;
  }
  return g.__snowbotsDb;
}

/** Returns the Drizzle client after the schema bootstrap has completed. */
export async function getDb(): Promise<DB> {
  const h = holder();
  await h.ready;
  return h.db;
}

export { schema };
