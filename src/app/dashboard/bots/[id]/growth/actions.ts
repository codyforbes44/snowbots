"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/app/dashboard/actions";
import { assertBotScope, guardState } from "@/lib/auth/guards";
import type { ZernioAccount } from "@/lib/db/schema";
import { getBotById } from "@/lib/services/bots";
import { getIntegration, saveIntegration } from "@/lib/services/integrations";
import { seal, unseal } from "@/lib/security";
import { isValidTimezone, planWeek, schedulePost, setPostStatus, updateCaption } from "@/lib/social/autopilot";
import { zernioListAccounts } from "@/lib/social/zernio";
import { scrapeUrl, ScrapeError } from "@/lib/knowledge/firecrawl";
import { deleteKnowledgeSource, storeKnowledge } from "@/lib/knowledge/store";
import { track } from "@/lib/services/analytics";

const path = (botId: string) => `/dashboard/bots/${botId}/growth`;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

// --- ManyChat -------------------------------------------------------------
export async function saveManychatAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const bot = await getBotById(botId);
  if (!bot) return { error: "Bot not found." };
  const enabled = fd.get("enabled") === "on";
  if (enabled && bot.contentTier === "mature") return { error: "DM channels are SFW-only; Mature bots stay on the age-gated web app." };
  const contentType = z.enum(["instagram", "facebook", "whatsapp", "telegram"]).catch("instagram").parse(str(fd, "contentType"));
  const apiKey = str(fd, "apiKey");
  await saveIntegration(botId, "manychat", {
    enabled,
    config: { contentType, ...(apiKey ? { apiKeySealed: seal(apiKey) } : {}) },
    rotateSecret: fd.get("rotate") === "on",
  });
  revalidatePath(path(botId));
  return { ok: enabled ? "ManyChat channel saved and enabled." : "Saved (channel disabled)." };
}

export async function disconnectManychatAppAction(botId: string): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  if (!(await getBotById(botId))) return { error: "Bot not found." };
  await saveIntegration(botId, "manychat", { enabled: false, config: { mode: undefined, pageId: undefined, pageName: undefined, appTokenSealed: undefined, installedAt: undefined } });
  revalidatePath(path(botId));
  return { ok: "Disconnected. Uninstall the SnowBots app in ManyChat too." };
}

// --- Zernio autopilot -----------------------------------------------------
function parseAccounts(raw: string): ZernioAccount[] | null {
  const out: ZernioAccount[] = [];
  for (const line of raw.split(/\n|,/).map((l) => l.trim()).filter(Boolean)) {
    const m = line.match(/^([a-z_]+)\s*:\s*([\w.-]+)$/i);
    if (!m) return null;
    out.push({ platform: m[1].toLowerCase(), accountId: m[2] });
  }
  return out;
}

export async function saveZernioAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const bot = await getBotById(botId);
  if (!bot) return { error: "Bot not found." };
  const enabled = fd.get("enabled") === "on";
  if (enabled && bot.contentTier === "mature") return { error: "Social autopilot is SFW-only (platform policies)." };
  const accounts = parseAccounts(str(fd, "accounts"));
  if (!accounts) return { error: "Accounts must be one per line as platform:accountId (e.g. instagram:65f1c0a9e2b5)." };
  const timezone = str(fd, "timezone") || "America/New_York";
  if (!isValidTimezone(timezone)) return { error: "Unknown timezone (use an IANA name like America/Denver)." };
  const apiKey = str(fd, "apiKey");
  await saveIntegration(botId, "zernio", {
    enabled,
    config: {
      accounts,
      timezone,
      postsPerWeek: Math.min(14, Math.max(1, Number(str(fd, "postsPerWeek")) || 3)),
      postHour: Math.min(23, Math.max(0, Number(str(fd, "postHour")) || 18)),
      approvalMode: fd.get("approvalMode") === "on",
      ...(apiKey ? { apiKeySealed: seal(apiKey) } : {}),
    },
  });
  revalidatePath(path(botId));
  return { ok: "Autopilot settings saved." };
}

export async function fetchZernioAccountsAction(botId: string): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const { config } = await getIntegration(botId, "zernio");
  const key = unseal(config.apiKeySealed) ?? process.env.ZERNIO_API_KEY;
  if (!key) return { error: "Add a Zernio API key first." };
  try {
    const accounts = await zernioListAccounts(key);
    if (!accounts.length) return { error: "No connected accounts found in Zernio." };
    await saveIntegration(botId, "zernio", { config: { accounts: accounts.map(({ platform, accountId }) => ({ platform, accountId })) } });
    revalidatePath(path(botId));
    return { ok: `Imported ${accounts.length} account(s): ${accounts.map((a) => `${a.platform}${a.username ? ` @${a.username}` : ""}`).join(", ")}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't reach Zernio." };
  }
}

export async function planWeekAction(botId: string): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  const res = await planWeek(botId);
  revalidatePath(path(botId));
  return res.ok ? { ok: `Planned ${res.postIds.length} posts — images are rendering.` } : { error: res.error };
}

export async function approvePostAction(botId: string, postId: string) {
  await assertBotScope(botId, { post: postId });
  await schedulePost(postId);
  revalidatePath(path(botId));
}

export async function rejectPostAction(botId: string, postId: string) {
  await assertBotScope(botId, { post: postId });
  await setPostStatus(postId, botId, "rejected");
  revalidatePath(path(botId));
}

export async function saveCaptionAction(botId: string, postId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId, { post: postId });
  if (g.error) return { error: g.error };
  const caption = str(fd, "caption");
  if (!caption) return { error: "Caption can't be empty." };
  const ok = await updateCaption(postId, botId, caption);
  revalidatePath(path(botId));
  return ok ? { ok: "Caption saved." } : { error: "Scheduled posts can't be edited here." };
}

// --- Knowledge (Firecrawl) -------------------------------------------------
export async function addKnowledgeAction(botId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guardState(botId);
  if (g.error) return { error: g.error };
  if (fd.get("consent") !== "on") return { error: "Confirm you own or have rights to use this content." };
  try {
    const page = await scrapeUrl(str(fd, "url"));
    const n = await storeKnowledge(botId, page.url, page.title, page.markdown);
    if (!n) return { error: "That page had no readable text." };
    await track(botId, null, "persona_imported", { mode: "knowledge", via: page.via, chunks: n });
    revalidatePath(path(botId));
    return { ok: `Imported ${n} knowledge snippets from "${page.title}"${page.via === "basic" ? " (basic mode — add FIRECRAWL_API_KEY for JS-rendered pages)" : ""}.` };
  } catch (err) {
    return { error: err instanceof ScrapeError ? err.message : "Import failed. Try again." };
  }
}

export async function deleteKnowledgeAction(botId: string, sourceUrl: string) {
  await assertBotScope(botId);
  await deleteKnowledgeSource(botId, sourceUrl);
  revalidatePath(path(botId));
}
