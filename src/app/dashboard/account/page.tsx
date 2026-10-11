import { ActionForm } from "@/components/action-form";
import { requireUser } from "@/lib/auth/session";
import { changePasswordAction, resendVerificationAction, updateProfileAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account · SnowBots" };

export default async function AccountPage() {
  const user = await requireUser("/dashboard/account");
  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Account</h1>
        <p className="mt-1 text-sm text-muted">
          {user.email} · <span className="capitalize">{user.role}</span> ·{" "}
          {user.emailVerified ? <span className="text-emerald-300">email confirmed</span> : <span className="text-amber-300">email not confirmed</span>}
        </p>
      </div>

      {!user.emailVerified && (
        <section className="card p-5">
          <h2 className="font-medium">Confirm your email</h2>
          <p className="mt-1 text-sm text-muted">We sent a confirmation link when you signed up. Need a new one?</p>
          <ActionForm action={resendVerificationAction} submitLabel="Resend confirmation email" pendingLabel="Sending…">
            <span />
          </ActionForm>
        </section>
      )}

      <section className="card p-5">
        <h2 className="font-medium">Profile</h2>
        <ActionForm action={updateProfileAction} submitLabel="Save" className="mt-4">
          <label className="label" htmlFor="name">Display name</label>
          <input id="name" name="name" defaultValue={user.name} maxLength={80} className="input" />
        </ActionForm>
      </section>

      <section className="card p-5">
        <h2 className="font-medium">Change password</h2>
        <p className="mt-1 text-sm text-muted">Changing your password signs out your other devices.</p>
        <ActionForm action={changePasswordAction} submitLabel="Update password" pendingLabel="Updating…" className="mt-4 space-y-3">
          <div>
            <label className="label" htmlFor="current">Current password</label>
            <input id="current" name="current" type="password" autoComplete="current-password" required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="next">New password</label>
            <input id="next" name="next" type="password" autoComplete="new-password" minLength={10} maxLength={200} required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="confirm">Confirm new password</label>
            <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={10} maxLength={200} required className="input" />
          </div>
        </ActionForm>
      </section>
    </div>
  );
}
