import Link from "next/link";
import { listBots } from "@/lib/services/bots";
import { getBotStats } from "@/lib/services/analytics";
import { requireUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requireUser("/dashboard");
  // Creators see their own bots; admins see every bot (including legacy, ownerless ones).
  const bots = await listBots(user.role === "admin" ? {} : { ownerId: user.id });
  const stats = await Promise.all(bots.map((b) => getBotStats(b.id)));

  return (
    <div>
      <h1 className="text-2xl font-semibold">{user.role === "admin" ? "All bots" : "Your bots"}</h1>
      <p className="mt-1 text-sm text-muted">Create, brand and track your AI personas.</p>

      {bots.length === 0 ? (
        <div className="card mt-8 p-10 text-center">
          <p className="text-muted">No bots yet.</p>
          <Link href="/dashboard/new" className="btn-primary mt-4">
            Create your first bot
          </Link>
        </div>
      ) : (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {bots.map((b, i) => (
            <Link key={b.id} href={`/dashboard/bots/${b.id}`} className="card group p-5 transition hover:border-accent">
              <div className="flex items-center gap-3">
                {b.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={b.avatarUrl} alt={b.name} className="h-10 w-10 rounded-full object-cover" />
                ) : (
                  <div
                    className="grid h-10 w-10 place-items-center rounded-full font-bold text-slate-950"
                    style={{ background: b.theme.primary }}
                  >
                    {b.name[0]}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{b.name}</div>
                  <div className="truncate text-xs text-muted">{b.tagline}</div>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] ${
                    b.published ? "bg-emerald-500/15 text-emerald-300" : "bg-white/10 text-muted"
                  }`}
                >
                  {b.published ? "Live" : "Draft"}
                </span>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <Stat label="Users" value={stats[i].users} />
                <Stat label="Messages" value={stats[i].messages} />
                <Stat label="Active 7d" value={stats[i].activeUsers7d} />
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-background/50 py-2">
      <div className="text-lg font-semibold">{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
    </div>
  );
}
