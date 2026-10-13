import "server-only";

/**
 * Transactional email via Resend (https://resend.com/docs/api-reference/emails/send-email).
 *   RESEND_API_KEY   re_...            (unset → emails are logged to the server console instead)
 *   EMAIL_FROM       "SnowBots <login@yourdomain.com>"  (default: Resend's shared test sender)
 *
 * Until a domain is verified in Resend, the shared `onboarding@resend.dev` sender can ONLY
 * deliver to the email address that owns the Resend account.
 */
export type SendResult = { ok: true; id?: string; logged?: boolean } | { ok: false; error: string };

export const emailConfigured = () => Boolean(process.env.RESEND_API_KEY);
const fromAddress = () => process.env.EMAIL_FROM || "SnowBots <onboarding@resend.dev>";

export async function sendEmail(msg: { to: string; subject: string; html: string; text: string; idempotencyKey?: string }): Promise<SendResult> {
  // Mock sender for headless tests (globalThis.__sbTestMailbox) and local e2e (EMAIL_DEV_OUTBOX file).
  const box = (globalThis as { __sbTestMailbox?: (typeof msg)[] }).__sbTestMailbox;
  if (box) {
    box.push(msg);
    return { ok: true, logged: true };
  }
  const key = process.env.RESEND_API_KEY;
  const outbox = process.env.EMAIL_DEV_OUTBOX;
  if (!key && outbox && !process.env.VERCEL) {
    const fs = await import("node:fs");
    fs.appendFileSync(outbox, JSON.stringify({ to: msg.to, subject: msg.subject, text: msg.text }) + "\n");
    return { ok: true, logged: true };
  }
  if (!key) {
    // Dev / not-yet-configured fallback. In production these logs are visible only to the project owner.
    console.warn(`[email] RESEND_API_KEY not set — not sent. To: ${msg.to} | ${msg.subject}\n${msg.text}`);
    return { ok: true, logged: true };
  }
  try {
    const res = await fetch(process.env.RESEND_API_BASE ?? "https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(msg.idempotencyKey ? { "Idempotency-Key": msg.idempotencyKey } : {}),
      },
      body: JSON.stringify({ from: fromAddress(), to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[email] Resend error", res.status, body.slice(0, 300));
      return { ok: false, error: `Email provider error (${res.status})` };
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, id: data.id };
  } catch (err) {
    console.error("[email] send failed", err);
    return { ok: false, error: "Email provider unreachable" };
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Minimal, client-safe transactional template (single CTA button + plain-text twin). */
export function actionEmail(opts: { heading: string; body: string; cta: string; url: string; footer?: string }) {
  const footer = opts.footer ?? "If you didn't request this, you can ignore this email.";
  const html = `<!doctype html><html><body style="margin:0;background:#0b1220;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#e2e8f0">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
<table width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#111a2e;border:1px solid #1f2a44;border-radius:14px">
<tr><td style="padding:32px">
<div style="font-size:18px;font-weight:600">❄️ SnowBots</div>
<h1 style="font-size:20px;margin:24px 0 8px">${esc(opts.heading)}</h1>
<p style="font-size:14px;line-height:1.6;color:#94a3b8;margin:0 0 24px">${esc(opts.body)}</p>
<a href="${esc(opts.url)}" style="display:inline-block;background:#38bdf8;color:#0b1220;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px">${esc(opts.cta)}</a>
<p style="font-size:12px;color:#64748b;margin:24px 0 0;word-break:break-all">Or paste this link: ${esc(opts.url)}</p>
<p style="font-size:12px;color:#64748b;margin:16px 0 0">${esc(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = `${opts.heading}\n\n${opts.body}\n\n${opts.cta}: ${opts.url}\n\n${footer}`;
  return { html, text };
}
