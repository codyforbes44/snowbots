import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { logoutAction } from "@/app/(auth)/actions";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser("/dashboard");
  return (
    <div className="snow-bg min-h-screen">
      <nav className="border-b border-border bg-background/70 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-3">
          <Link href="/" className="font-semibold tracking-tight">
            ❄️ SnowBots
          </Link>
          <Link href="/dashboard" className="text-sm text-muted hover:text-foreground">
            Bots
          </Link>
          {user.role === "admin" && (
            <Link href="/admin" className="text-sm text-muted hover:text-foreground">
              Admin
            </Link>
          )}
          <div className="flex-1" />
          <Link href="/dashboard/new" className="btn-primary py-1.5">
            + New bot
          </Link>
          <Link href="/dashboard/account" className="max-w-[12rem] truncate text-sm text-muted hover:text-foreground" title={user.email}>
            {user.name || user.email}
          </Link>
          <form action={logoutAction}>
            <button className="text-sm text-muted hover:text-foreground">Log out</button>
          </form>
        </div>
      </nav>
      {!user.emailVerified && (
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-6 py-2 text-center text-sm text-amber-200">
          Please confirm your email ({user.email}).{" "}
          <Link href="/dashboard/account" className="underline">
            Resend link
          </Link>
        </div>
      )}
      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}
