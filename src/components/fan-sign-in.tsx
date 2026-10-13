"use client";

import { useState } from "react";

/** Email magic-link sign-in form for fans (used in chat and on /account). */
export function FanSignIn({ returnPath = "/account", compact = false, cta = "Email me a sign-in link" }: { returnPath?: string; compact?: boolean; cta?: string }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/fan/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, returnPath }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) {
        setError(body.error ?? "Couldn't send the link. Try again.");
        return;
      }
      window.location.href = "/check-email";
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={compact ? "flex flex-col gap-2 sm:flex-row" : "space-y-3"}>
      <label className="sr-only" htmlFor="fan-email">Email</label>
      <input
        id="fan-email"
        type="email"
        required
        autoComplete="email"
        placeholder="you@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className={`input ${compact ? "flex-1" : "w-full"}`}
      />
      <button className={`btn-primary ${compact ? "" : "w-full"}`} disabled={busy}>
        {busy ? "Sending…" : cta}
      </button>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </form>
  );
}
