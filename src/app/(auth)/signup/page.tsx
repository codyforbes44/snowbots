import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { getCurrentUser } from "@/lib/auth/session";
import { PASSWORD_MIN } from "@/lib/auth/crypto";
import { signupAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create account · SnowBots" };

export default async function SignupPage() {
  if (await getCurrentUser()) redirect("/dashboard");
  return (
    <>
      <h1 className="text-xl font-semibold">Create your creator account</h1>
      <p className="mt-1 text-sm text-muted">Build, brand and grow AI characters.</p>
      <ActionForm action={signupAction} submitLabel="Create account" pendingLabel="Creating…" className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="name">Name</label>
          <input id="name" name="name" autoComplete="name" maxLength={80} className="input" />
        </div>
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required className="input" />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} required className="input" />
          <p className="mt-1 text-xs text-muted">At least {PASSWORD_MIN} characters.</p>
        </div>
        <label className="flex items-start gap-2 text-xs text-muted">
          <input type="checkbox" name="terms" className="mt-0.5" required />
          <span>
            I&apos;m 18+, I agree to the{" "}
            <a href="/terms" target="_blank" rel="noopener" className="underline">Terms</a> and{" "}
            <a href="/acceptable-use" target="_blank" rel="noopener" className="underline">Acceptable Use Policy</a>, and characters I create are
            fictional adults, not based on real people.
          </span>
        </label>
      </ActionForm>
      <p className="mt-6 text-center text-sm text-muted">
        Already have an account? <Link href="/login" className="text-accent hover:underline">Log in</Link>
      </p>
    </>
  );
}
