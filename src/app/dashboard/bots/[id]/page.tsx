import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { getBotById, listDomains, listVersions } from "@/lib/services/bots";
import { getBotStats, getDailyMessages } from "@/lib/services/analytics";
import { modelChain, isMockMode } from "@/lib/ai/router";
import {
  addDomainAction,
  removeDomainAction,
  rollbackVersion,
  saveBranding,
  savePersona,
  setContentTierAction,
} from "../../actions";
import { matureReadiness } from "@/lib/safety/age";

export const dynamic = "force-dynamic";

export default async function BotEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bot = await getBotById(id);
  if (!bot) notFound();

  const [stats, daily, versions, domains] = await Promise.all([
    getBotStats(id),
    getDailyMessages(id),
    listVersions(id),
    listDomains(id),
  ]);
  const p = bot.version.persona;
  const mature = matureReadiness();
  const peak = Math.max(1, ...daily.map((d) => d.n));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-4">
        {bot.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={bot.avatarUrl} alt={bot.name} className="h-12 w-12 rounded-full object-cover" />
        ) : (
          <div
            className="grid h-12 w-12 place-items-center rounded-full text-xl font-bold text-slate-950"
            style={{ background: bot.theme.primary }}
          >
            {bot.name[0]}
          </div>
        )}
        <div className="flex-1">
          <h1 className="text-2xl font-semibold">{bot.name}</h1>
          <p className="text-sm text-muted">
            /b/{bot.slug} · v{bot.version.version} · {bot.contentTier}
          </p>
        </div>
        <Link href={`/dashboard/bots/${bot.id}/look`} className="btn-ghost">
          🎨 Look &amp; images
        </Link>
        <Link href={`/dashboard/bots/${bot.id}/growth`} className="btn-ghost">
          🚀 Growth
        </Link>
        {bot.published ? (
          <Link href={`/b/${bot.slug}`} target="_blank" className="btn-primary">
            Open live chat ↗
          </Link>
        ) : (
          <span className="text-sm text-muted">Draft — publish in Branding to go live</span>
        )}
      </div>

      {/* Analytics */}
      <section className="card p-6">
        <h2 className="font-semibold">Analytics</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
          {[
            ["Users", stats.users],
            ["Conversations", stats.conversations],
            ["Messages", stats.messages],
            ["Active 7d", stats.activeUsers7d],
            ["Msgs / user", stats.avgMessagesPerUser],
            ["Blocked", stats.blocked],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg bg-background/50 p-3">
              <div className="text-xl font-semibold">{value}</div>
              <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
            </div>
          ))}
        </div>
        <div className="mt-6 flex h-24 items-end gap-1" aria-label="Messages per day, last 14 days">
          {daily.map((d) => (
            <div key={d.day} className="group relative flex-1">
              <div
                className="rounded-t bg-accent/70 transition group-hover:bg-accent"
                style={{ height: `${Math.max(4, (d.n / peak) * 96)}px` }}
              />
              <span className="pointer-events-none absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-black px-1.5 py-0.5 text-[10px] group-hover:block">
                {d.day.slice(5)}: {d.n}
              </span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-8 lg:grid-cols-3">
        {/* Persona */}
        <section className="card p-6 lg:col-span-2">
          <h2 className="font-semibold">Persona & model</h2>
          <p className="text-xs text-muted">Every save creates a new version you can roll back to.</p>
          <ActionForm
            key={bot.version.id}
            action={savePersona.bind(null, id)}
            submitLabel="Save new version"
            className="mt-4 space-y-4"
          >
            <Field name="personality" label="Personality" rows={3} value={p.personality} />
            <Field name="backstory" label="Backstory" rows={3} value={p.backstory} />
            <Field name="speakingStyle" label="Speaking style" rows={2} value={p.speakingStyle} />
            <Field name="greeting" label="Greeting" rows={2} value={p.greeting} />
            <Field name="exampleDialogue" label="Example dialogue" rows={4} value={p.exampleDialogue} />
            <Field name="boundaries" label="Boundaries" rows={2} value={p.boundaries} />
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor="modelTier">
                  Model tier
                </label>
                <select id="modelTier" name="modelTier" defaultValue={bot.version.modelPolicy.tier} className="input">
                  <option value="fast">Fast (cheapest)</option>
                  <option value="balanced">Balanced</option>
                  <option value="premium">Premium (best quality)</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="temperature">
                  Creativity
                </label>
                <input
                  id="temperature"
                  name="temperature"
                  type="number"
                  step="0.1"
                  min="0"
                  max="1.5"
                  defaultValue={bot.version.modelPolicy.temperature}
                  className="input"
                />
              </div>
              <div>
                <label className="label" htmlFor="note">
                  Version note
                </label>
                <input id="note" name="note" className="input" placeholder="e.g. more playful tone" />
              </div>
            </div>
            <p className="text-xs text-muted">
              Routing chain:{" "}
              {isMockMode()
                ? "dev mock (no API key)"
                : modelChain(bot.contentTier, bot.version.modelPolicy.tier).join(" → ") || "not configured"}
            </p>
          </ActionForm>
        </section>

        <div className="space-y-8">
          {/* Branding */}
          <section className="card p-6">
            <h2 className="font-semibold">Branding</h2>
            <ActionForm action={saveBranding.bind(null, id)} submitLabel="Save branding" className="mt-4 space-y-3">
              <Input name="name" label="Name" value={bot.name} />
              <Input name="tagline" label="Tagline" value={bot.tagline} />
              <Input name="avatarUrl" label="Avatar URL (https)" value={bot.avatarUrl ?? ""} />
              <div className="grid grid-cols-2 gap-3">
                <Input name="primary" label="Accent" value={bot.theme.primary} type="color" />
                <Input name="background" label="Background" value={bot.theme.background} type="color" />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="published" defaultChecked={bot.published} className="accent-sky-400" />
                Published (publicly reachable)
              </label>
            </ActionForm>
          </section>

          {/* Content rating */}
          <section className="card p-6">
            <h2 className="font-semibold">Content rating</h2>
            <p className="mt-1 text-xs text-muted">
              Mature characters are web-only, require visitors to pass age verification, and never use SFW image/video providers, DMs or social
              autopilot.
            </p>
            <ActionForm action={setContentTierAction.bind(null, id)} submitLabel="Save rating" className="mt-4 space-y-3">
              <select name="contentTier" defaultValue={bot.contentTier} className="input">
                <option value="standard">Standard (SFW)</option>
                <option value="mature" disabled={!mature.ready && bot.contentTier !== "mature"}>
                  Mature (18+, age-verified){mature.ready ? "" : " · not configured"}
                </option>
              </select>
              <label className="flex items-start gap-2 text-xs text-muted">
                <input type="checkbox" name="attest" className="mt-0.5 accent-sky-400" />
                This character is a fictional adult (25+) and is not based on any real person.
              </label>
              <p className="text-xs text-muted">
                Server status: age verification {mature.provider ? `✅ ${mature.provider}` : "❌ not configured"} · adult chat models{" "}
                {mature.chatModels ? "✅" : "❌"} · Mature images {mature.images ? "✅" : "❌ (Comfy pipeline pending)"}
              </p>
            </ActionForm>
          </section>

          {/* Versions */}
          <section className="card p-6">
            <h2 className="font-semibold">Versions</h2>
            <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto">
              {versions.map((v) => (
                <li key={v.id} className="flex items-center gap-2 rounded-lg bg-background/50 px-3 py-2 text-sm">
                  <span className="font-mono text-xs text-muted">v{v.version}</span>
                  <span className="flex-1 truncate">{v.note}</span>
                  {v.id === bot.activeVersionId ? (
                    <span className="text-xs text-emerald-300">active</span>
                  ) : (
                    <form action={rollbackVersion.bind(null, id, v.id)}>
                      <button className="text-xs text-accent hover:underline">Restore</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {/* Domains */}
          <section className="card p-6">
            <h2 className="font-semibold">Custom domains</h2>
            <ul className="mt-3 space-y-2">
              {domains.map((d) => (
                <li key={d.hostname} className="flex items-center gap-2 text-sm">
                  <span className="flex-1 truncate font-mono text-xs">{d.hostname}</span>
                  <span className={`text-[10px] ${d.verified ? "text-emerald-300" : "text-amber-300"}`}>
                    {d.verified ? "verified" : "pending DNS"}
                  </span>
                  <form action={removeDomainAction.bind(null, id, d.hostname)}>
                    <button className="text-xs text-red-400 hover:underline">Remove</button>
                  </form>
                </li>
              ))}
            </ul>
            <ActionForm action={addDomainAction.bind(null, id)} submitLabel="Add domain" className="mt-3">
              <input name="hostname" className="input" placeholder="chat.yourbrand.com" required />
            </ActionForm>
          </section>
        </div>
      </div>
    </div>
  );
}

function Field({ name, label, rows, value }: { name: string; label: string; rows: number; value: string }) {
  return (
    <div>
      <label className="label" htmlFor={name}>
        {label}
      </label>
      <textarea id={name} name={name} rows={rows} defaultValue={value} className="input" />
    </div>
  );
}

function Input({ name, label, value, type = "text" }: { name: string; label: string; value: string; type?: string }) {
  return (
    <div>
      <label className="label" htmlFor={name}>
        {label}
      </label>
      <input id={name} name={name} type={type} defaultValue={value} className={type === "color" ? "h-10 w-full cursor-pointer rounded-lg border border-border bg-transparent" : "input"} />
    </div>
  );
}
