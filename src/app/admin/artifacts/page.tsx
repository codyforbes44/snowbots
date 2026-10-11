import { listArtifacts } from "@/lib/admin/queries";
import { deleteArtifactAction } from "../actions";
import { Badge, fmtBytes, fmtDate } from "../ui";

export default async function AdminArtifacts() {
  const items = await listArtifacts();
  const groups = new Map<string, typeof items>();
  for (const it of items) groups.set(it.source, [...(groups.get(it.source) ?? []), it]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Build images</h1>
        <p className="mt-1 text-sm text-muted">
          Test images and videos produced while building SnowBots (provider smoke tests, Kontext edits, dev runs). Imported with{" "}
          <code className="rounded bg-white/10 px-1">npm run import:build-media</code>. {items.length} item{items.length === 1 ? "" : "s"}.
        </p>
      </div>

      {items.length === 0 && (
        <div className="card p-10 text-center text-muted">Nothing imported yet. Run the import script against this deployment.</div>
      )}

      {[...groups.entries()].map(([source, list]) => (
        <section key={source}>
          <h2 className="mb-3 font-medium">
            {source} <span className="text-sm text-muted">({list.length})</span>
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {list.map((a) => {
              const src = `/api/admin/artifacts/${a.id}`;
              const meta = a.meta as Record<string, unknown>;
              const qa = meta.qa as { score?: number; identity?: number; pass?: boolean } | undefined;
              return (
                <div key={a.id} className="card overflow-hidden">
                  <div className="aspect-[4/5] bg-background/60">
                    {a.mimeType.startsWith("video/") ? (
                      <video src={src} controls preload="metadata" className="h-full w-full object-cover" />
                    ) : (
                      <a href={src} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={src} alt={a.label} loading="lazy" className="h-full w-full object-cover" />
                      </a>
                    )}
                  </div>
                  <div className="space-y-1.5 p-3 text-xs">
                    <div className="truncate font-medium" title={a.label}>{a.label || a.sourceKey}</div>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge>{a.mimeType.split("/")[1]}</Badge>
                      <Badge>{fmtBytes(a.bytes)}</Badge>
                      {typeof meta.provider === "string" && <Badge tone="accent">{meta.provider}</Badge>}
                      {typeof meta.kind === "string" && <Badge>{meta.kind}</Badge>}
                      {qa?.score != null && <Badge tone={qa.pass ? "ok" : "bad"}>QA {qa.score}/10</Badge>}
                      {qa?.identity != null && <Badge tone="accent">face {qa.identity}/10</Badge>}
                    </div>
                    <div className="text-muted">{fmtDate(a.producedAt ?? a.createdAt)}</div>
                    {typeof meta.prompt === "string" && (
                      <details>
                        <summary className="cursor-pointer text-muted">Prompt</summary>
                        <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] text-muted">{meta.prompt}</p>
                      </details>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="truncate font-mono text-[10px] text-muted" title={a.sourceKey}>{a.sourceKey}</span>
                      <form action={deleteArtifactAction.bind(null, a.id)}>
                        <button className="text-[11px] text-red-300 hover:underline">Remove</button>
                      </form>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
