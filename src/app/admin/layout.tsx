import Link from "next/link";
import { requireAdmin } from "@/lib/auth/session";
import { logoutAction } from "@/app/(auth)/actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin · SnowBots", robots: { index: false } };

const NAV = [
  ["/admin", "Overview"],
  ["/admin/users", "Users"],
  ["/admin/bots", "Bots"],
  ["/admin/media", "Media"],
  ["/admin/artifacts", "Build images"],
  ["/admin/audit", "Audit log"],
] as const;

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  return (
    <div className="snow-bg min-h-screen">
      <nav className="border-b border-border bg-background/70 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-5 px-6 py-3">
          <Link href="/admin" className="font-semibold tracking-tight">
            ❄️ SnowBots <span className="ml-1 rounded bg-accent/20 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-accent">Admin</span>
          </Link>
          {NAV.map(([href, label]) => (
            <Link key={href} href={href} className="text-sm text-muted hover:text-foreground">
              {label}
            </Link>
          ))}
          <div className="flex-1" />
          <Link href="/dashboard" className="text-sm text-muted hover:text-foreground">Creator dashboard</Link>
          <span className="max-w-[12rem] truncate text-sm text-muted" title={admin.email}>{admin.email}</span>
          <form action={logoutAction}>
            <button className="text-sm text-muted hover:text-foreground">Log out</button>
          </form>
        </div>
      </nav>
      <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
    </div>
  );
}
