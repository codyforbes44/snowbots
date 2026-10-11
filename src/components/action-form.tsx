"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/app/dashboard/actions";

type Props = {
  action: (state: ActionState, fd: FormData) => Promise<ActionState>;
  submitLabel: string;
  pendingLabel?: string;
  className?: string;
  children: React.ReactNode;
};

/** Form wrapper for server actions: pending state + inline success/error feedback. */
export function ActionForm({ action, submitLabel, pendingLabel, className, children }: Props) {
  const [state, formAction] = useActionState(action, undefined);
  return (
    <form action={formAction} className={className}>
      {children}
      <div className="mt-4 flex items-center gap-3">
        <Submit label={submitLabel} pendingLabel={pendingLabel} />
        {state?.error && <p className="text-sm text-red-400">{state.error}</p>}
        {state?.ok && <p className="text-sm text-emerald-300">{state.ok}</p>}
      </div>
    </form>
  );
}

function Submit({ label, pendingLabel }: { label: string; pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn-primary" disabled={pending}>
      {pending ? (pendingLabel ?? "Saving…") : label}
    </button>
  );
}
