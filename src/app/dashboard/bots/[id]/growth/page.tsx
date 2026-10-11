import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { getBotById } from "@/lib/services/bots";
import { getIntegration } from "@/lib/services/integrations";
import { countEvents } from "@/lib/services/analytics";
import { listPosts, postContent } from "@/lib/social/autopilot";
import { listKnowledgeSources } from "@/lib/knowledge/store";
import { firecrawlEnabled } from "@/lib/knowledge/firecrawl";
import { getActiveSheet } from "@/lib/media/chat-photo";
import { absoluteUrl } from "@/lib/security";
import { connectCode } from "@/lib/channels/manychat-app";
import {
  addKnowledgeAction,
  approvePostAction,
  deleteKnowledgeAction,
  disconnectManychatAppAction,
  fetchZernioAccountsAction,
  planWeekAction,
  rejectPostAction,
  saveCaptionAction,
  saveManychatAction,
  saveZernioAction,
} from "./actions";

export const dynamic = "force-dynamic";

const STATUS_STYLE: Record<string, string> = {
  generating: "text-sky-300",
  ready: "text-amber-300",
  scheduled: "text-emerald-300",
  rejected: "text-muted",
  failed: "text-red-400",
};

export default async function GrowthPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bot = await getBotById(id);
  if (!bot) notFound();

  const [manychat, zernio, posts, sources, sheet, dms, pushes, scheduled] = await Promise.all([
    getIntegration(id, "manychat"),
    getIntegration(id, "zernio"),
    listPosts(id),
    listKnowledgeSources(id),
    getActiveSheet(id),
    countEvents(id, "channel_message"),
    countEvents(id, "channel_push"),
    countEvents(id, "social_post_scheduled"),
  ]);
  const webhook = absoluteUrl(`/api/channels/manychat/${id}`);
  const mature = bot.contentTier === "mature";
  const busy = posts.some((p) => p.status === "generating");
  const zernioKey = Boolean(zernio.config.apiKeySealed || process.env.ZERNIO_API_KEY);
  const manychatKey = Boolean(manychat.config.apiKeySealed || process.env.MANYCHAT_API_KEY);
  const code = connectCode(id);
  const installUrl = process.env.MANYCHAT_APP_INSTALL_URL ?? "";

  return (
    <div className="space-y-8">
      <AutoRefresh active={busy} />
      <div className="flex flex-wrap items-center gap-4">
        <Link href={`/dashboard/bots/${id}`} className="text-sm text-muted hover:text-foreground">
          ← {bot.name}
        </Link>
        <h1 className="flex-1 text-2xl font-semibold">Growth: channels, autopilot & knowledge</h1>
        <span className="rounded-full border border-border px-3 py-1 text-xs text-muted">
          30 days: {dms} DMs · {pushes} media pushes · {scheduled} posts scheduled
        </span>
      </div>
      {mature && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
          This bot is Mature. DM channels and social autopilot are SFW-only (Meta / platform policies) and stay disabled.
        </p>
      )}

      {/* ManyChat */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 font-semibold">💬 ManyChat DMs (Instagram / Messenger / WhatsApp / Telegram)</h2>
          <span className={`text-xs ${manychat.enabled ? "text-emerald-300" : "text-muted"}`}>{manychat.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Fans DM your Instagram, ManyChat forwards each message here, and {bot.name} answers in character. Memory, XP and credits are shared
          with the web app, and photos and videos are pushed back into the DM when they finish rendering.
        </p>

        {!mature && (
          <div className="mt-4 space-y-3 rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm">
            {manychat.config.mode === "app" && manychat.config.pageId ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="flex-1">
                  ✅ Connected via the SnowBots ManyChat App to <b>{manychat.config.pageName || `account ${manychat.config.pageId}`}</b>
                  {manychat.config.installedAt && <span className="text-muted"> · {new Date(manychat.config.installedAt).toLocaleDateString()}</span>}
                </p>
                <ActionForm action={disconnectManychatAppAction.bind(null, id)} submitLabel="Disconnect">
                  <span className="sr-only">Disconnect ManyChat</span>
                </ActionForm>
              </div>
            ) : (
              <p className="font-semibold">⚡ One-click connect (recommended)</p>
            )}
            <ol className="list-decimal space-y-2 pl-5 text-xs">
              <li>
                Copy your connect code (valid 30 days):
                <code className="mt-1 block break-all rounded bg-black/40 p-2 select-all">{code}</code>
              </li>
              <li>
                {installUrl ? (
                  <a href={installUrl} target="_blank" rel="noreferrer" className="text-sky-300 underline">
                    Install the SnowBots app in ManyChat
                  </a>
                ) : (
                  <span className="text-amber-300">Install link not configured (set MANYCHAT_APP_INSTALL_URL)</span>
                )}{" "}
                and paste the code if it asks (it may not — that&apos;s fine).
              </li>
              <li>
                In ManyChat, open your <b>Default Reply</b> (or a keyword) flow → <b>Action</b> → <b>Apps</b> → <b>SnowBots</b> →{" "}
                <b>Reply as my SnowBots character</b>. Paste the connect code into <b>SnowBots connect code</b> and set &ldquo;Message&rdquo; to{" "}
                <b>Last Text Input</b>. The first DM links the account.
              </li>
            </ol>
          </div>
        )}

        <details className="mt-4">
          <summary className="cursor-pointer text-xs text-muted">Advanced: manual webhook setup (without the app)</summary>
        <ActionForm action={saveManychatAction.bind(null, id)} submitLabel="Save ManyChat" className="mt-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="enabled" defaultChecked={manychat.enabled} disabled={mature} /> Enable channel
            </label>
            <div>
              <label className="label" htmlFor="contentType">
                Default channel
              </label>
              <select id="contentType" name="contentType" defaultValue={manychat.config.contentType} className="input">
                <option value="instagram">Instagram</option>
                <option value="facebook">Messenger</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="telegram">Telegram</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="mcKey">
                ManyChat API key {manychatKey && <span className="text-emerald-300">(set)</span>}
              </label>
              <input id="mcKey" name="apiKey" type="password" className="input" placeholder="Leave blank to keep" autoComplete="off" />
            </div>
          </div>
          <label className="mt-3 flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" name="rotate" /> Rotate webhook secret
          </label>
        </ActionForm>
        {manychat.secret && (
          <div className="mt-4 space-y-2 rounded-xl border border-border bg-black/20 p-4 text-xs">
            <p className="font-semibold">Setup in ManyChat: Default Reply / Keyword flow → Action → External Request</p>
            <p>
              <span className="text-muted">POST</span> <code className="break-all">{webhook}</code>
            </p>
            <p>
              <span className="text-muted">Header</span> <code className="break-all">Authorization: Bearer {manychat.secret}</code>
            </p>
            <p className="text-muted">Body (JSON):</p>
            <pre className="overflow-x-auto rounded bg-black/40 p-2">{`{ "subscriber_id": "{{user_id}}", "text": "{{last_input_text}}", "first_name": "{{first_name}}", "channel": "${manychat.config.contentType}" }`}</pre>
            <p className="text-muted">
              Response mapping: use a <b>Dynamic Block</b> (the reply is ManyChat v2 JSON). Add the API key above so photos and videos can be
              pushed after they render. Pushes only go out inside Meta&apos;s 24-hour window.
            </p>
          </div>
        )}
        </details>
      </section>

      {/* Zernio */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 font-semibold">📅 Social autopilot (Zernio)</h2>
          <span className={`text-xs ${zernio.enabled ? "text-emerald-300" : "text-muted"}`}>
            {zernio.enabled ? "Weekly plan on (Mondays)" : "Off"} · {zernioKey ? "Zernio connected" : "dry-run (no API key)"}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Each week the Art Director plans on-brand posts and renders them with the same character sheet as in-chat photos, so it&apos;s always
          the same face. Zernio then schedules them to every account you connect. Every caption gets an AI-generated disclosure.
        </p>
        <ActionForm action={saveZernioAction.bind(null, id)} submitLabel="Save autopilot" className="mt-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="enabled" defaultChecked={zernio.enabled} disabled={mature} /> Weekly autopilot
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="approvalMode" defaultChecked={zernio.config.approvalMode} /> Require my approval
            </label>
            <div>
              <label className="label" htmlFor="zKey">
                Zernio API key {zernioKey && <span className="text-emerald-300">(set)</span>}
              </label>
              <input id="zKey" name="apiKey" type="password" className="input" placeholder="Leave blank to keep" autoComplete="off" />
            </div>
            <div>
              <label className="label" htmlFor="postsPerWeek">
                Posts / week
              </label>
              <input id="postsPerWeek" name="postsPerWeek" type="number" min={1} max={14} defaultValue={zernio.config.postsPerWeek} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="postHour">
                Post hour (0-23)
              </label>
              <input id="postHour" name="postHour" type="number" min={0} max={23} defaultValue={zernio.config.postHour} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="timezone">
                Timezone
              </label>
              <input id="timezone" name="timezone" defaultValue={zernio.config.timezone} className="input" />
            </div>
          </div>
          <label className="label mt-4" htmlFor="accounts">
            Accounts (one per line, platform:accountId)
          </label>
          <textarea
            id="accounts"
            name="accounts"
            rows={3}
            className="input font-mono text-xs"
            defaultValue={zernio.config.accounts.map((a) => `${a.platform}:${a.accountId}`).join("\n")}
            placeholder={"instagram:65f1c0a9e2b5af0012ab34cd\ntiktok:65f1c0a9e2b5af0012ab34ce"}
          />
        </ActionForm>
        <div className="mt-4 flex flex-wrap gap-4">
          <ActionForm action={fetchZernioAccountsAction.bind(null, id)} submitLabel="Import accounts from Zernio" pendingLabel="Fetching…">
            <span />
          </ActionForm>
          <ActionForm action={planWeekAction.bind(null, id)} submitLabel="✨ Plan this week now" pendingLabel="Planning…">
            {!sheet?.anchorAssetId && <p className="text-xs text-amber-300">Activate a character sheet first (Look &amp; images).</p>}
          </ActionForm>
        </div>

        {posts.length > 0 && (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {posts.map((p) => (
              <div key={p.id} className="overflow-hidden rounded-xl border border-border bg-black/20">
                <div className="aspect-[4/5] bg-white/5">
                  {p.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.imageUrl} alt={p.caption} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full place-items-center text-xs text-muted">{p.imageStatus === "failed" ? "Image failed" : "Rendering…"}</div>
                  )}
                </div>
                <div className="space-y-2 p-3 text-xs">
                  <div className="flex justify-between">
                    <span className={STATUS_STYLE[p.status] ?? ""}>{p.status}</span>
                    <span className="text-muted">
                      {p.scheduledLocal.replace("T", " ").slice(0, 16)} {p.timezone}
                    </span>
                  </div>
                  {p.status === "ready" || p.status === "generating" ? (
                    <ActionForm action={saveCaptionAction.bind(null, id, p.id)} submitLabel="Save caption">
                      <textarea name="caption" rows={3} className="input text-xs" defaultValue={p.caption} maxLength={400} />
                    </ActionForm>
                  ) : (
                    <p className="whitespace-pre-wrap">{postContent(p.caption, p.hashtags)}</p>
                  )}
                  {p.error && <p className="text-red-400">{p.error}</p>}
                  {p.externalId && <p className="text-muted">Zernio: {p.externalId}</p>}
                  {p.status === "ready" && (
                    <div className="flex gap-2">
                      <form action={approvePostAction.bind(null, id, p.id)}>
                        <button className="btn-primary px-3 py-1.5 text-xs">Approve &amp; schedule</button>
                      </form>
                      <form action={rejectPostAction.bind(null, id, p.id)}>
                        <button className="btn-ghost px-3 py-1.5 text-xs">Reject</button>
                      </form>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Knowledge */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 font-semibold">📚 Knowledge from your website (Firecrawl)</h2>
          <span className="text-xs text-muted">{firecrawlEnabled() ? "Firecrawl" : "Basic fetch (add FIRECRAWL_API_KEY)"}</span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Import pages such as your about, FAQ or link-in-bio. {bot.name} uses the most relevant snippets as reference facts. Only text is
          imported, never photos of people.
        </p>
        <ActionForm action={addKnowledgeAction.bind(null, id)} submitLabel="Import page" pendingLabel="Reading page…" className="mt-4">
          <input name="url" type="url" required className="input" placeholder="https://yourbrand.com/about" />
          <label className="mt-2 flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" name="consent" required /> I own this content or have the right to use it
          </label>
        </ActionForm>
        {sources.length > 0 && (
          <ul className="mt-4 divide-y divide-border text-sm">
            {sources.map((s) => (
              <li key={s.sourceUrl} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{s.title || s.sourceUrl}</p>
                  <p className="truncate text-xs text-muted">
                    {s.sourceUrl} · {s.chunks} snippets · {Math.round(s.chars / 1000)}k chars
                  </p>
                </div>
                <form action={deleteKnowledgeAction.bind(null, id, s.sourceUrl)}>
                  <button className="btn-ghost px-3 py-1 text-xs">Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
