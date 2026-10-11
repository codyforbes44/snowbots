import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { forgotAction } from "../actions";

export const metadata = { title: "Reset password · SnowBots" };

export default function ForgotPasswordPage() {
  return (
    <>
      <h1 className="text-xl font-semibold">Forgot your password?</h1>
      <p className="mt-1 text-sm text-muted">We&apos;ll email you a link to choose a new one.</p>
      <ActionForm action={forgotAction} submitLabel="Send reset link" pendingLabel="Sending…" className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required className="input" />
        </div>
      </ActionForm>
      <p className="mt-6 text-center text-sm text-muted">
        <Link href="/login" className="text-accent hover:underline">Back to log in</Link>
      </p>
    </>
  );
}
