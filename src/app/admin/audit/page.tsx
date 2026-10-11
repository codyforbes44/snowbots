import { listAudit } from "@/lib/admin/queries";
import { fmtDate } from "../ui";

export default async function AdminAudit() {
  const rows = await listAudit(300);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Audit log</h1>
        <p className="mt-1 text-sm text-muted">Sign-ins, account changes and every admin action (latest 300).</p>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3">When</th>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Target</th>
              <th className="px-4 py-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-muted">No entries yet.</td></tr>}
            {rows.map(({ entry: e, actorEmail }) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap px-4 py-2 text-xs text-muted">{fmtDate(e.createdAt)}</td>
                <td className="px-4 py-2 text-xs">{actorEmail ?? e.actorId ?? "system"}</td>
                <td className={`px-4 py-2 font-mono text-xs ${e.action.includes("failed") ? "text-amber-300" : e.action.startsWith("admin.") ? "text-accent" : ""}`}>{e.action}</td>
                <td className="px-4 py-2 font-mono text-[11px] text-muted">{e.targetType ? `${e.targetType}:${e.targetId}` : "—"}</td>
                <td className="max-w-xs truncate px-4 py-2 font-mono text-[11px] text-muted" title={JSON.stringify(e.meta)}>
                  {Object.keys(e.meta).length ? JSON.stringify(e.meta) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
