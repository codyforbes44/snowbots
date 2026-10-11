import "server-only";
import { after } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { getBotById } from "@/lib/services/bots";
import { getIntegration, saveIntegration } from "@/lib/services/integrations";
import { track } from "@/lib/services/analytics";
import { safeEqual, seal, signToken, unseal, verifyToken } from "@/lib/security";
import { dynamicBlock, handleManychatMessage, manychatPageInfo, normalizeChannel, sendManychatContent } from "./manychat";

/**
 * SnowBots ManyChat App (Dev Program) — one-click connection instead of pasting API keys + webhooks.
 *
 * 1. Platform owner pastes `buildManychatManifest()` into ManyChat → Profile → Applications (scripts/manychat-manifest.ts).
 * 2. Creator copies a connect code from their character's Growth page and opens the app's install link.
 *    ManyChat asks for the code (auth.params) and POSTs { app_token, page_id, connect_code } to /app/install.
 * 3. Creator drops the "Reply as my SnowBots character" action into a Default Reply / keyword flow.
 *    ManyChat POSTs the message to /app/reply; app actions can't return messages, so we answer 200
 *    immediately and deliver the reply (and later photos/videos) with sendContent using the App Key.
 *
 * Trust: ManyChat doesn't sign requests, so every call must carry the static X-SnowBots-App-Secret
 * header baked into the manifest (MANYCHAT_APP_SECRET); replies must also present the page's App Key.
 */
export const APP_SECRET_HEADER = "x-snowbots-app-secret";
const CONNECT_TTL_SEC = 30 * 24 * 3600;

export function appSecretOk(req: Request): boolean {
  const expected = process.env.MANYCHAT_APP_SECRET;
  const got = req.headers.get(APP_SECRET_HEADER);
  return Boolean(expected && got && safeEqual(got, expected));
}

export const connectCode = (botId: string) => signToken({ p: "mc_connect", b: botId, exp: Math.floor(Date.now() / 1000) + CONNECT_TTL_SEC });

export function verifyConnectCode(code: string): string | null {
  const t = verifyToken<{ p: string; b: string; exp: number }>(code.trim());
  return t?.p === "mc_connect" && typeof t.b === "string" ? t.b : null;
}

/**
 * The app.json pasted into ManyChat's developer portal (no comments allowed there).
 * Shape follows ManyChat's Technical Specification (notion.so/manychat/Technical-Specification):
 *   auth { type: "APIKEY", params, request (install handshake), connection { headers } }
 *   actions[] { name, title, description, guidance, forms[], requests[] { method, url, headers[], payload, mapping[] } }
 * Variables: form/auth fields use [[name]]; ManyChat system fields use {{name}}.
 */
export function buildManychatManifest(appUrl: string, secret: string) {
  const base = appUrl.replace(/\/$/, "");
  const headers = ["Content-Type: application/json", `X-SnowBots-App-Secret: ${secret}`];
  return {
    auth: {
      type: "APIKEY",
      params: [{ name: "connect_code", title: "SnowBots connect code (copy it from your character's Growth page)" }],
      request: {
        url: `${base}/api/channels/manychat/app/install`,
        method: "POST",
        headers,
        mapping: [],
        payload: { app_token: "{{app_token}}", page_id: "{{page_id}}", app_id: "{{app_id}}", connect_code: "[[connect_code]]" },
      },
      // Added by ManyChat to every action request, so each call carries the creator's connect code.
      connection: { headers: { "X-SnowBots-Connect": "[[connect_code]]" } },
    },
    actions: [
      {
        name: "reply_as_character",
        title: "Reply as my SnowBots character",
        description: "Your AI character answers the contact's message in their own voice (and can send photos/videos).",
        guidance: "Put this action in your Default Reply (or keyword) flow.\nLeave the fields as they are unless SnowBots support asks you to change them.",
        forms: [
          { name: "message", type: "string", title: "Message to answer (optional: defaults to the contact's last message)", default: "-" },
          { name: "code", type: "string", title: "SnowBots connect code (optional if you entered it at install)", default: "-" },
        ],
        requests: [
          {
            method: "POST",
            url: `${base}/api/channels/manychat/app/reply`,
            headers,
            // Only documented action system fields: User Id, Page Id, First Name, Last Name, Full Name, Gender,
            // Locale, Language, Timezone, Optin Phone, Phone, Optin Email, Email, Last Input Text.
            payload: {
              page_id: "{{page_id}}",
              subscriber_id: "{{user_id}}",
              first_name: "{{first_name}}",
              last_input: "{{last_input_text}}",
              text: "[[message]]",
              connect_code: "[[code]]",
            },
            mapping: [],
          },
        ],
      },
    ],
  };
}

const idStr = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1).max(64));
/** Unresolved ManyChat variables arrive literally ("{{name}}" / "[[name]]"); "-" is our optional-field default. */
const unplaceheld = (v: unknown) =>
  typeof v === "string" && (/^\s*(\{\{[^}]*\}\}|\[\[[^\]]*\]\])\s*$/.test(v) || !v.trim() || v.trim() === "-") ? undefined : v;

export const installSchema = z.object({
  app_token: z.string().trim().min(8).max(512),
  page_id: idStr,
  app_id: z.union([z.string(), z.number()]).optional(),
  connect_code: z.preprocess(unplaceheld, z.string().trim().min(10).max(2048).optional()),
});

type Result = { status: number; body: Record<string, unknown> };

export async function installManychatApp(input: z.infer<typeof installSchema>): Promise<Result> {
  // ManyChat may not collect auth params; the code can arrive later with the first action call instead.
  if (!input.connect_code) return { status: 200, body: { ok: true, pending: true, next: "Add your SnowBots connect code to the 'Reply as my SnowBots character' action." } };
  const botId = verifyConnectCode(input.connect_code);
  if (!botId) return { status: 400, body: { error: "Invalid or expired SnowBots connect code — copy a fresh one from the Growth page." } };
  return bindPage(botId, input.page_id, input.app_token);
}

/** Links a ManyChat account (page) + its App Key to a character. One account routes to one character. */
export async function bindPage(botId: string, pageId: string, appToken: string): Promise<Result> {
  const bot = await getBotById(botId);
  if (!bot) return { status: 404, body: { error: "Character not found" } };
  if (bot.contentTier === "mature") return { status: 403, body: { error: "Mature characters can't be connected to DM channels" } };

  // Best effort: confirms the App Key really belongs to this page (needs the Page Info scope in "API Access").
  const info = await manychatPageInfo(appToken).catch(() => null);
  if (info && info.id !== pageId) return { status: 400, body: { error: "App Key does not match this ManyChat account" } };

  const prev = await findAppIntegration(pageId);
  if (prev && prev.botId !== botId) {
    await saveIntegration(prev.botId, "manychat", { enabled: false, config: { pageId: undefined, appTokenSealed: undefined, mode: undefined } });
  }
  await saveIntegration(botId, "manychat", {
    enabled: true,
    config: { mode: "app", pageId, pageName: info?.name ?? "", appTokenSealed: seal(appToken), installedAt: new Date().toISOString() },
  });
  await track(botId, null, "channel_message", { channel: "manychat", event: "app_installed", pageId, verified: Boolean(info) });
  return { status: 200, body: { ok: true, character: bot.name } };
}

export async function findAppIntegration(pageId: string) {
  const db = await getDb();
  const [row] = await db
    .select({ botId: schema.botIntegrations.botId })
    .from(schema.botIntegrations)
    .where(and(eq(schema.botIntegrations.provider, "manychat"), sql`${schema.botIntegrations.config}->>'pageId' = ${pageId}`));
  return row ? getIntegration(row.botId, "manychat") : null;
}

export const replySchema = z
  .object({
    page_id: idStr,
    subscriber_id: z.preprocess(unplaceheld, idStr.optional()),
    contact_id: z.preprocess(unplaceheld, idStr.optional()),
    text: z.preprocess(unplaceheld, z.string().trim().max(2000).optional()),
    last_input: z.preprocess(unplaceheld, z.string().trim().max(2000).optional()),
    first_name: z.preprocess(unplaceheld, z.string().max(80).optional()),
    channel: z.preprocess(unplaceheld, z.string().max(32).optional()),
    connect_code: z.preprocess(unplaceheld, z.string().trim().max(2048).optional()),
    app_token: z.preprocess(unplaceheld, z.string().max(512).optional()),
  })
  .transform((v) => ({ ...v, subscriber_id: v.subscriber_id ?? v.contact_id, text: v.text || v.last_input }))
  .pipe(
    z.object({
      page_id: z.string(),
      subscriber_id: z.string().min(1),
      text: z.string().min(1),
      first_name: z.string().optional(),
      channel: z.string().optional(),
      connect_code: z.string().optional(),
      app_token: z.string().optional(),
    }),
  );

/** Normalizes an optional header/body value: drops unresolved placeholders and "-" defaults. */
export const resolvedValue = (v: string | null | undefined) => (unplaceheld(v ?? undefined) as string | undefined) ?? undefined;

/** Validates an action call and schedules the reply. Returns immediately (ManyChat waits ~10s at most). */
export async function handleManychatAppReply(
  input: z.infer<typeof replySchema>,
  appTokenHeader: string | null,
  connectHeader: string | null = null,
): Promise<Result> {
  const token = resolvedValue(appTokenHeader) ?? input.app_token;
  const code = input.connect_code ?? resolvedValue(connectHeader);
  let integration = await findAppIntegration(input.page_id);

  // Requests are already authenticated as ManyChat (app secret header) and page_id is a ManyChat system
  // field. A valid connect code proves the creator chose this character, so it can (re)link the account.
  if (code) {
    const codeBot = verifyConnectCode(code);
    if (!codeBot) return { status: 400, body: { error: "Invalid or expired SnowBots connect code — copy a fresh one from the Growth page." } };
    const current = unseal(integration?.config.appTokenSealed);
    if (!integration || integration.botId !== codeBot || (token && (!current || !safeEqual(current, token)))) {
      const bindToken = token ?? current;
      if (!bindToken) return { status: 409, body: { error: "SnowBots hasn't received this account's App Key — enable API Access scopes and reinstall the app." } };
      const bound = await bindPage(codeBot, input.page_id, bindToken);
      if (bound.status !== 200) return bound;
      integration = await getIntegration(codeBot, "manychat");
    }
  }

  const stored = unseal(integration?.config.appTokenSealed);
  if (!integration || !stored) return { status: 409, body: { error: "This ManyChat account isn't linked yet — add your SnowBots connect code (install screen or action)." } };
  if (token && !safeEqual(token, stored)) return { status: 401, body: { error: "Unknown ManyChat install" } };
  const bot = await getBotById(integration.botId);
  if (!bot || bot.contentTier === "mature") return { status: 403, body: { error: "Character unavailable on DM channels" } };

  const contentType = normalizeChannel(input.channel) ?? integration.config.contentType;
  if (!integration.enabled || !bot.published) {
    await sendManychatContent(stored, input.subscriber_id, dynamicBlock(contentType, [{ type: "text", text: "I'm taking a little break right now — back soon! ❄️" }]).content);
    return { status: 200, body: { ok: true, paused: true } };
  }

  const work = async () => {
    try {
      const block = await handleManychatMessage(
        bot,
        { subscriber_id: input.subscriber_id, text: input.text, first_name: input.first_name || undefined, channel: contentType },
        contentType,
        { timeoutMs: Number(process.env.MANYCHAT_APP_REPLY_TIMEOUT_MS ?? 25_000) },
      );
      await sendManychatContent(stored, input.subscriber_id, block.content);
    } catch (err) {
      console.error("[manychat-app] reply failed", err);
      await sendManychatContent(stored, input.subscriber_id, dynamicBlock(contentType, [{ type: "text", text: "Sorry, I zoned out for a sec 😅 say that again?" }]).content).catch(() => {});
    }
  };
  try {
    after(work);
  } catch {
    await work(); // outside a request scope (scripts/tests)
  }
  return { status: 200, body: { ok: true, status: "replying" } };
}
