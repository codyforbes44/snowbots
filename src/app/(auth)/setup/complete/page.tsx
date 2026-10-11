import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { peekToken } from "@/lib/auth/accounts";
import { PASSWORD_MIN } from "@/lib/auth/crypto";
import { setupCompleteAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set admin password · SnowBots" };

export default async function SetupCompletePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams;
  const valid = await peekToken(token, "admin_setup");
  if (!valid) {
    return (
      <>
        <h1 className="text-xl font-semibold">Link expired</h1>
        <p className="mt-2 text-sm text-muted">This setup link is invalid, used, or older than 24 hours.</p>
        <Link href="/setup" className="btn-primary mt-6 w-full">Start again</Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-xl font-semibold">Set the admin password</h1>
      <p className="mt-1 text-sm text-muted">{valid.user.email}</p>
      <ActionForm action={setupCompleteAction.bind(null, token)} submitLabel="Create admin account" className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} required className="input" />
        </div>
        <div>
          <label className="label" htmlFor="confirm">Confirm password</label>
          <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} required className="input" />
        </div>
      </ActionForm>
    </>
  );
}
