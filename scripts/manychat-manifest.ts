// Prints the SnowBots ManyChat App manifest (paste into ManyChat → Profile → Applications → your app → Application JSON).
// Run: npx tsx --conditions=react-server --env-file=.env.local scripts/manychat-manifest.ts [https://public.app.url]
// Requires MANYCHAT_APP_SECRET (baked into the manifest headers) and a PUBLIC https URL ManyChat can reach.
import { buildManychatManifest } from "@/lib/channels/manychat-app";

export {};

const url = process.argv[2] ?? process.env.NEXT_PUBLIC_APP_URL ?? "";
const secret = process.env.MANYCHAT_APP_SECRET ?? "";
if (!secret) {
  console.error("Set MANYCHAT_APP_SECRET in .env.local first (e.g. `openssl rand -hex 24`).");
  process.exit(1);
}
if (!/^https:\/\//.test(url) || /localhost|127\.0\.0\.1/.test(url)) {
  console.error(`ManyChat needs a public https URL (got "${url || "nothing"}"). Pass one as an argument or set NEXT_PUBLIC_APP_URL.`);
  process.exit(1);
}
console.log(JSON.stringify(buildManychatManifest(url, secret), null, 2));
