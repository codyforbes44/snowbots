import Link from "next/link";
import { overviewStats, systemStatus } from "@/lib/admin/queries";
import { Badge, StatCard, fmtDate } from "./ui";

export default async function AdminOverview() {
  const [s, sys] = await Promise.all([overviewStats(), Promise.resolve(systemStatus())]);
  const media = s.mediaByStatus;
  const mediaTotal = Object.values(media).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Overview</h1>
        <p className="mt-1 text-sm text-muted">Platform health at a glance.</p>
      </div>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Creator accounts" value={s.users.total} sub={`${s.users.admins} admin · ${s.users.unverified} unverified · ${s.users.disabled} disabled`} />
        <StatCard label="Bots" value={s.bots.total} sub={`${s.bots.published} live · ${s.bots.mature} mature · ${s.bots.unowned} unassigned`} />
        <StatCard label="Fans (end users)" value={s.endUsers} sub={`${s.messages.total} messages · ${s.messages.last7d} in 7d`} />
        <StatCard
          label="Media"
          value={mediaTotal}
          sub={`${media.succeeded ?? 0} ok · ${(media.queued ?? 0) + (media.running ?? 0)} pending · ${media.failed ?? 0} failed · ${media.blocked ?? 0} blocked`}
        />
        <StatCard label="QA graded" value={s.qa.graded} sub={s.qa.passRate == null ? "no grades yet" : `${Math.round(s.qa.passRate * 100)}% pass`} />
        <StatCard label="Avg quality score" value={s.qa.avgScore == null ? "—" : s.qa.avgScore.toFixed(1)} sub="vision grader, 1–10" />
        <StatCard label="Avg face match" value={s.qa.avgIdentity == null ? "—" : s.qa.avgIdentity.toFixed(1)} sub="vs anchor portrait, 1–10" />
        <StatCard label="Build images" value={<Link href="/admin/artifacts" className="hover:text-accent">{s.artifacts}</Link>} sub="smoke tests & dev runs" />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Recent sign-ups</h2>
            <Link href="/admin/users" className="text-xs text-accent hover:underline">All users</Link>
          </div>
          <ul className="mt-3 divide-y divide-border text-sm">
            {s.recentUsers.length === 0 && <li className="py-2 text-muted">No accounts yet.</li>}
            {s.recentUsers.map((u) => (
              <li key={u.id} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate">{u.email}</span>
                {u.role === "admin" && <Badge tone="accent">admin</Badge>}
                {!u.verified && <Badge tone="warn">unverified</Badge>}
                <span className="text-xs text-muted">{fmtDate(u.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Recent failed media jobs</h2>
            <Link href="/admin/media?status=failed" className="text-xs text-accent hover:underline">All failures</Link>
          </div>
          <ul className="mt-3 divide-y divide-border text-sm">
            {s.failed.length === 0 && <li className="py-2 text-muted">None. 🎉</li>}
            {s.failed.map((f) => (
              <li key={f.id} className="py-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs">{f.kind}</span>
                  <Badge>{f.provider ?? "—"}</Badge>
                  <span className="flex-1" />
                  <span className="text-xs text-muted">{fmtDate(f.createdAt)}</span>
                </div>
                <div className="mt-0.5 truncate text-xs text-red-300" title={f.error ?? ""}>{f.error ?? "unknown error"}</div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="card p-5">
        <h2 className="font-medium">System status</h2>
        <p className="mt-1 text-xs text-muted">Shows whether each integration is configured. Key values are never displayed.</p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {sys.map((x) => (
            <div key={x.name} className="flex items-center gap-2 rounded-lg bg-background/50 px-3 py-2 text-sm">
              <span className={`h-2 w-2 shrink-0 rounded-full ${x.ok ? "bg-emerald-400" : "bg-amber-400"}`} />
              <span className="font-medium">{x.name}</span>
              <span className="ml-auto truncate text-xs text-muted" title={x.detail}>{x.detail}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
