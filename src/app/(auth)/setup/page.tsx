import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { adminExists } from "@/lib/auth/accounts";
import { emailConfigured } from "@/lib/email";
import { setupRequestAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin setup · SnowBots" };

/** First-run admin bootstrap. Disappears once an admin exists. */
export default async function SetupPage() {
  if (await adminExists()) {
    return (
      <>
        <h1 className="text-xl font-semibold">Setup complete</h1>
        <p className="mt-2 text-sm text-muted">An administrator already exists.</p>
        <Link href="/login" className="btn-primary mt-6 w-full">Log in</Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-xl font-semibold">Create the admin account</h1>
      <p className="mt-1 text-sm text-muted">Enter the administrator email. If it&apos;s on the server&apos;s allow-list, we&apos;ll email a one-time setup link to that inbox.</p>
      {!emailConfigured() && (
        <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          Email isn&apos;t configured (RESEND_API_KEY). The setup link will be written to the server logs instead.
        </p>
      )}
      <ActionForm action={setupRequestAction} submitLabel="Email me a setup link" pendingLabel="Sending…" className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="email">Admin email</label>
          <input id="email" name="email" type="email" autoComplete="email" required className="input" />
        </div>
      </ActionForm>
    </>
  );
}
