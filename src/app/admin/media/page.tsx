import Link from "next/link";
import { listMedia, MEDIA_PAGE, type MediaFilter } from "@/lib/admin/queries";
import type { MediaKind, MediaStatus } from "@/lib/db/schema";
import { takedownMediaAction } from "../actions";
import { Badge, fmtDate } from "../ui";

const STATUSES: MediaStatus[] = ["succeeded", "queued", "running", "failed", "blocked"];
const KINDS: MediaKind[] = ["anchor_candidate", "sheet_ref", "chat_photo", "edit", "video", "social_post"];

type SP = { status?: string; kind?: string; botId?: string; provider?: string; page?: string };

export default async function AdminMedia({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const filter: MediaFilter = {
    status: STATUSES.includes(sp.status as MediaStatus) ? (sp.status as MediaStatus) : undefined,
    kind: KINDS.includes(sp.kind as MediaKind) ? (sp.kind as MediaKind) : undefined,
    botId: sp.botId || undefined,
    provider: sp.provider || undefined,
    page: Number(sp.page) || 1,
  };
  const { rows, total, page, providers } = await listMedia(filter);
  const pages = Math.max(1, Math.ceil(total / MEDIA_PAGE));
  const qs = (over: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...over }).filter(([, v]) => v) as [string, string][]);
    return `/admin/media?${p}`;
  };
  const back = qs({});

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Media</h1>
        <p className="mt-1 text-sm text-muted">Every generated image and video across all bots, including private chat photos. {total} result{total === 1 ? "" : "s"}.</p>
      </div>

      <form className="card flex flex-wrap items-end gap-3 p-4">
        <Select name="status" label="Status" value={sp.status} options={STATUSES} />
        <Select name="kind" label="Kind" value={sp.kind} options={KINDS} />
        <Select name="provider" label="Provider" value={sp.provider} options={[...providers, "none"]} />
        <div>
          <label className="label" htmlFor="botId">Bot ID</label>
          <input id="botId" name="botId" defaultValue={sp.botId} placeholder="any" className="input h-9 w-48 py-1 text-sm" />
        </div>
        <button className="btn-primary h-9 py-1">Filter</button>
        <Link href="/admin/media" className="btn-ghost h-9 py-1">Reset</Link>
      </form>

      {rows.length === 0 ? (
        <div className="card p-10 text-center text-muted">No media matches these filters.</div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {rows.map((a) => {
            const src = `/api/admin/media/${a.id}`;
            const isVideo = a.kind === "video" || a.mimeType?.startsWith("video/");
            return (
              <div key={a.id} className="card overflow-hidden">
                <div className="relative aspect-[4/5] bg-background/60">
                  {a.storageKey ? (
                    isVideo ? (
                      <video src={src} controls preload="metadata" className="h-full w-full object-cover" />
                    ) : (
                      <a href={src} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={src} alt={a.promptText.slice(0, 80)} loading="lazy" className="h-full w-full object-cover" />
                      </a>
                    )
                  ) : (
                    <div className="grid h-full place-items-center p-4 text-center text-xs text-muted">{a.status === "blocked" ? "Removed / blocked" : a.status === "failed" ? a.error ?? "Failed" : "No file yet"}</div>
                  )}
                  <div className="absolute left-2 top-2 flex flex-wrap gap-1">
                    <Badge tone={a.status === "succeeded" ? "ok" : a.status === "failed" || a.status === "blocked" ? "bad" : "warn"}>{a.status}</Badge>
                    {a.locked && <Badge tone="warn">locked</Badge>}
                    {a.endUserId && <Badge>private</Badge>}
                  </div>
                </div>
                <div className="space-y-1.5 p-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono">{a.kind}</span>
                    {a.label && <span className="text-muted">· {a.label}</span>}
                    <span className="flex-1" />
                    <span className="text-muted">{fmtDate(a.createdAt)}</span>
                  </div>
                  <div className="truncate text-muted">
                    <Link href={qs({ botId: a.botId, page: undefined })} className="hover:text-accent">{a.botName ?? a.botId}</Link> · {a.provider ?? "—"}{a.model ? ` / ${a.model}` : ""}
                  </div>
                  {a.qa && (
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={a.qa.pass ? "ok" : "bad"}>QA {a.qa.score}/10</Badge>
                      {a.qa.identity != null && <Badge tone={a.qa.sameIdentity === false ? "bad" : "accent"}>face {a.qa.identity}/10</Badge>}
                      <Badge>{a.qa.tries} tr{a.qa.tries === 1 ? "y" : "ies"}</Badge>
                      {!a.qa.appearsAdult && <Badge tone="bad">age?</Badge>}
                    </div>
                  )}
                  <details>
                    <summary className="cursor-pointer text-muted">Prompt & details</summary>
                    <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] text-muted">{a.promptText}</p>
                    {a.qa?.issues?.length ? <p className="mt-1 text-[11px] text-amber-300">Issues: {a.qa.issues.join("; ")}</p> : null}
                    {a.error && <p className="mt-1 text-[11px] text-red-300">{a.error}</p>}
                    <p className="mt-1 font-mono text-[10px] text-muted">{a.id}</p>
                  </details>
                  {a.status !== "blocked" && a.storageKey && (
                    <form action={takedownMediaAction.bind(null, a.id, back)}>
                      <button className="text-[11px] text-red-300 hover:underline">Take down</button>
                    </form>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          {page > 1 && <Link href={qs({ page: String(page - 1) })} className="btn-ghost">← Prev</Link>}
          <span className="text-muted">Page {page} of {pages}</span>
          {page < pages && <Link href={qs({ page: String(page + 1) })} className="btn-ghost">Next →</Link>}
        </div>
      )}
    </div>
  );
}

function Select({ name, label, value, options }: { name: string; label: string; value?: string; options: readonly string[] }) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <select id={name} name={name} defaultValue={value ?? ""} className="input h-9 py-1 text-sm">
        <option value="">any</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}
