import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { peekToken } from "@/lib/auth/accounts";
import { verifyEmailAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confirm email · SnowBots" };

/** Confirmation needs a click: mail scanners that prefetch links must not burn the token. */
export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams;
  const valid = await peekToken(token, "verify_email");
  if (!valid) {
    return (
      <>
        <h1 className="text-xl font-semibold">Link expired</h1>
        <p className="mt-2 text-sm text-muted">This confirmation link is invalid or already used. You can send a new one from your account page.</p>
        <Link href="/dashboard/account" className="btn-primary mt-6 w-full">Go to account</Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-xl font-semibold">Confirm your email</h1>
      <p className="mt-1 text-sm text-muted">{valid.user.email}</p>
      <ActionForm action={verifyEmailAction.bind(null, token)} submitLabel="Confirm email" pendingLabel="Confirming…" className="mt-6">
        <span />
      </ActionForm>
      <p className="mt-6 text-center text-sm text-muted">
        <Link href="/dashboard" className="text-accent hover:underline">Continue to dashboard</Link>
      </p>
    </>
  );
}
