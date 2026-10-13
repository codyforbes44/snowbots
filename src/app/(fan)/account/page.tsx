import { FanSignIn } from "@/components/fan-sign-in";
import { getFanContext } from "@/lib/fan/accounts";
import { ensureWelcomeGrant, getBalance, WELCOME_CREDITS } from "@/lib/services/credits";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your account" };

const ERRORS: Record<string, string> = {
  link: "That sign-in link is invalid, was already used, or has expired. Request a new one below.",
  confirm: "Type DELETE to confirm account deletion.",
  rate: "Too many attempts. Please wait a few minutes.",
};

export default async function Page({ searchParams }: { searchParams: Promise<{ error?: string; deleted?: string; signedOut?: string }> }) {
  const sp = await searchParams;
  const fan = await getFanContext();
  const notice = sp.error ? ERRORS[sp.error] : sp.deleted ? "Your account and its data were deleted." : sp.signedOut ? "You're signed out." : null;

  if (!fan.loggedIn) {
    return (
      <>
        <h1 className="text-xl font-semibold">Sign in</h1>
        {notice && <p className="mt-3 rounded-lg bg-white/5 px-3 py-2 text-xs">{notice}</p>}
        <p className="mt-2 text-sm text-muted">
          No password needed. We&apos;ll email you a link. Signing in saves your chats on every device
          {WELCOME_CREDITS > 0 ? ` and adds ${WELCOME_CREDITS} free credits the first time` : ""}.
        </p>
        <div className="mt-6">
          <FanSignIn returnPath="/account" />
        </div>
      </>
    );
  }

  await ensureWelcomeGrant(fan.endUserId);
  const balance = await getBalance(fan.endUserId);
  return (
    <>
      <h1 className="text-xl font-semibold">Your account</h1>
      {notice && <p className="mt-3 rounded-lg bg-white/5 px-3 py-2 text-xs">{notice}</p>}
      <dl className="mt-6 space-y-3 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Email</dt>
          <dd className="truncate" data-testid="fan-email">{fan.email}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Credits</dt>
          <dd data-testid="fan-balance">💎 {balance}</dd>
        </div>
      </dl>
      <form action="/api/fan/logout" method="post" className="mt-6">
        <button className="btn-ghost w-full">Sign out</button>
      </form>
      <details className="mt-8 text-sm">
        <summary className="cursor-pointer text-red-400">Delete my account</summary>
        <p className="mt-2 text-xs text-muted">
          This permanently deletes your chats, memories, photos and progress on every device, and any remaining credits. Purchase records are
          kept anonymized as required by law. This can&apos;t be undone.
        </p>
        <form action="/api/fan/delete" method="post" className="mt-3 space-y-2">
          <label className="label" htmlFor="confirm">Type DELETE to confirm</label>
          <input id="confirm" name="confirm" required className="input w-full" autoComplete="off" />
          <button className="w-full rounded-lg border border-red-500/50 px-4 py-2 text-red-300 hover:bg-red-500/10">Delete account</button>
        </form>
      </details>
    </>
  );
}
