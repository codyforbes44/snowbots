import Link from "next/link";
import { listAllBots } from "@/lib/admin/queries";
import { reassignBotAction, setBotPublishedAction } from "../actions";
import { Badge, Flash, fmtDate } from "../ui";

export default async function AdminBots({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const bots = await listAllBots();
  const btn = "rounded-md border border-border px-2 py-1 text-xs hover:border-accent hover:text-accent";
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Bots</h1>
        <p className="mt-1 text-sm text-muted">Every bot on the platform. Unassigned bots are visible only to admins.</p>
      </div>
      <Flash ok={ok} error={error} />
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3">Bot</th>
              <th className="px-4 py-3">State</th>
              <th className="px-4 py-3">Messages</th>
              <th className="px-4 py-3">Media</th>
              <th className="px-4 py-3">Owner</th>
              <th className="px-4 py-3">Created</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {bots.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-muted">No bots yet.</td></tr>}
            {bots.map((b) => (
              <tr key={b.id} className="align-top">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    {b.avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={b.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
                    ) : (
                      <div className="grid h-8 w-8 place-items-center rounded-full text-xs font-bold text-slate-950" style={{ background: b.theme.primary }}>{b.name[0]}</div>
                    )}
                    <div>
                      <div className="font-medium">{b.name}</div>
                      <div className="text-xs text-muted">/{b.slug}</div>
                    </div>
                  </div>
                </td>
                <td className="space-x-1 px-4 py-3">
                  {b.published ? <Badge tone="ok">live</Badge> : <Badge>draft</Badge>}
                  {b.contentTier === "mature" && <Badge tone="warn">mature</Badge>}
                </td>
                <td className="px-4 py-3">{b.messages}</td>
                <td className="px-4 py-3">
                  <Link href={`/admin/media?botId=${b.id}`} className="hover:text-accent">{b.media}</Link>
                </td>
                <td className="px-4 py-3">
                  <form action={reassignBotAction.bind(null, b.id)} className="flex gap-1.5">
                    <input name="owner" type="email" defaultValue={b.ownerEmail ?? ""} placeholder="unassigned" className="input h-8 w-52 py-1 text-xs" />
                    <button className={btn}>Save</button>
                  </form>
                </td>
                <td className="px-4 py-3 text-xs text-muted">{fmtDate(b.createdAt)}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    <Link href={`/dashboard/bots/${b.id}`} className={btn}>Manage</Link>
                    <Link href={`/b/${b.slug}`} target="_blank" className={btn}>Open chat ↗</Link>
                    <form action={setBotPublishedAction.bind(null, b.id, !b.published)}>
                      <button className={btn}>{b.published ? "Unpublish" : "Publish"}</button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
