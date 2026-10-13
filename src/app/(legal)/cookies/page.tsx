import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";

export const metadata: Metadata = { title: "Cookie Policy · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Cookie Policy" />
      <p>We use only strictly necessary first-party cookies. We do not use advertising or third-party tracking cookies.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Cookie</th>
            <th scope="col">Purpose</th>
            <th scope="col">Duration</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><code>sb_uid</code></td>
            <td>Anonymous fan ID: keeps your chat history, memories, XP, credits and 18+ confirmation.</td>
            <td>1 year</td>
          </tr>
          <tr>
            <td><code>sb_fan</code></td>
            <td>Signed-in session for fan accounts (set after you open an email sign-in link).</td>
            <td>30 days, or until sign-out</td>
          </tr>
          <tr>
            <td><code>sb_session</code></td>
            <td>Signed-in session for creator and admin accounts.</td>
            <td>Until sign-out or expiry</td>
          </tr>
        </tbody>
      </table>
      <p>
        All are HttpOnly and set only by us. Clearing them signs you out and starts a new anonymous fan ID. If we add analytics or other optional cookies,
        we will update this page and ask for consent where required. See the <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </>
  );
}
