import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { peekToken } from "@/lib/auth/accounts";
import { PASSWORD_MIN } from "@/lib/auth/crypto";
import { resetAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Choose a new password · SnowBots" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams;
  const valid = await peekToken(token, "reset_password");
  if (!valid) {
    return (
      <>
        <h1 className="text-xl font-semibold">Link expired</h1>
        <p className="mt-2 text-sm text-muted">This reset link is invalid, already used, or older than 60 minutes.</p>
        <Link href="/forgot-password" className="btn-primary mt-6 w-full">Send a new link</Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-xl font-semibold">Choose a new password</h1>
      <p className="mt-1 text-sm text-muted">For {valid.user.email}. You&apos;ll be signed out everywhere else.</p>
      <ActionForm action={resetAction.bind(null, token)} submitLabel="Save password" className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="password">New password</label>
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
