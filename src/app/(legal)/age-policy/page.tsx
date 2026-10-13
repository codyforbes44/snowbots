import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "18+ Policy · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="18+ Age Policy" />
      <p>The Service is only for adults aged 18 or older (or the age of majority where you live, if higher).</p>
      <h2>How we check</h2>
      <ul>
        <li>
          <strong>Self-attestation:</strong> before your first chat you must confirm you are 18+ and accept the <Link href="/terms">Terms</Link>. We record
          the time and the Terms version.
        </li>
        <li>
          <strong>Age verification for mature content:</strong> characters rated Mature require an additional age check by a third-party provider before
          anything is shown. We only store the outcome (pass or fail), never your ID or images. Mature content is not available on DM channels.
        </li>
      </ul>
      <h2>Characters</h2>
      <p>All characters are fictional adults. Content that depicts or suggests minors is prohibited (see the <Link href="/acceptable-use">Acceptable Use Policy</Link>).</p>
      <h2>Underage users</h2>
      <p>
        If we learn a user is under 18, we end access and delete their data. Parents or guardians can contact {LEGAL.contactEmail}. Parental-control tools
        are listed at <a href="https://www.connectsafely.org/controls/">connectsafely.org</a>.
      </p>
    </>
  );
}
