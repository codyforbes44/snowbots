import { ActionForm } from "@/components/action-form";
import { listUsers } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/auth/session";
import { createUserAction, userOpAction } from "../actions";
import { Badge, Flash, fmtDate } from "../ui";

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string; ok?: string; error?: string }> }) {
  const me = await requireAdmin();
  const { q, ok, error } = await searchParams;
  const users = await listUsers(q?.trim() || undefined);
  const btn = "rounded-md border border-border px-2 py-1 text-xs hover:border-accent hover:text-accent";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex-1">
          <h1 className="text-2xl font-semibold">Users</h1>
          <p className="mt-1 text-sm text-muted">Creator and admin accounts. Fans are anonymous and not listed here.</p>
        </div>
        <form className="flex gap-2">
          <input name="q" defaultValue={q} placeholder="Search email or name" className="input w-64" />
          <button className="btn-ghost">Search</button>
        </form>
      </div>

      <Flash ok={ok} error={error} />

      <details className="card p-5">
        <summary className="cursor-pointer font-medium">+ Invite a user</summary>
        <ActionForm action={createUserAction} submitLabel="Send invite" pendingLabel="Inviting…" className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="inv-email">Email</label>
            <input id="inv-email" name="email" type="email" required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="inv-name">Name</label>
            <input id="inv-name" name="name" className="input" />
          </div>
          <div>
            <label className="label" htmlFor="inv-role">Role</label>
            <select id="inv-role" name="role" className="input">
              <option value="creator">Creator</option>
              <option value="admin">Admin</option>
            </select>
          </div>
        </ActionForm>
        <p className="mt-2 text-xs text-muted">They get a one-hour link to set their password (which also confirms their email).</p>
      </details>

      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3">User</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Bots</th>
              <th className="px-4 py-3">Last login</th>
              <th className="px-4 py-3">Joined</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-muted">No users found.</td></tr>
            )}
            {users.map((u) => {
              const self = u.id === me.id;
              return (
                <tr key={u.id} className="align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium">{u.email}{self && <span className="ml-1 text-xs text-muted">(you)</span>}</div>
                    <div className="text-xs text-muted">{u.name || "—"} · <span className="font-mono">{u.id}</span></div>
                  </td>
                  <td className="space-x-1 px-4 py-3">
                    <Badge tone={u.role === "admin" ? "accent" : "muted"}>{u.role}</Badge>
                    {u.status === "disabled" ? <Badge tone="bad">disabled</Badge> : <Badge tone="ok">active</Badge>}
                    {!u.emailVerifiedAt && <Badge tone="warn">unverified</Badge>}
                    {!u.hasPassword && <Badge tone="warn">no password</Badge>}
                    {u.sessions > 0 && <Badge>{u.sessions} session{u.sessions > 1 ? "s" : ""}</Badge>}
                  </td>
                  <td className="px-4 py-3">{u.bots}</td>
                  <td className="px-4 py-3 text-xs text-muted">{fmtDate(u.lastLoginAt)}</td>
                  <td className="px-4 py-3 text-xs text-muted">{fmtDate(u.createdAt)}</td>
                  <td className="px-4 py-3">
                    <form action={userOpAction.bind(null, u.id)} className="flex flex-wrap gap-1.5">
                      {u.role === "admin"
                        ? !self && <button name="op" value="make_creator" className={btn}>Make creator</button>
                        : <button name="op" value="make_admin" className={btn}>Make admin</button>}
                      {!self && (u.status === "active"
                        ? <button name="op" value="disable" className={btn}>Disable</button>
                        : <button name="op" value="enable" className={btn}>Enable</button>)}
                      {!u.emailVerifiedAt && <button name="op" value="verify" className={btn}>Mark verified</button>}
                      <button name="op" value="reset" className={btn}>Send reset link</button>
                      {u.sessions > 0 && <button name="op" value="signout" className={btn}>Sign out everywhere</button>}
                    </form>
                    {!self && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs text-red-300">Delete…</summary>
                        <form action={userOpAction.bind(null, u.id)} className="mt-2 flex gap-1.5">
                          <input name="confirm" placeholder="Type DELETE" className="input h-8 w-28 py-1 text-xs" />
                          <button name="op" value="delete" className="rounded-md border border-red-500/40 px-2 py-1 text-xs text-red-300 hover:bg-red-500/10">Delete user</button>
                        </form>
                      </details>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
