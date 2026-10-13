import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Contact · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Contact" />
      <ul>
        <li>Support, billing and refunds: {LEGAL.contactEmail}</li>
        <li>Privacy requests: {LEGAL.privacyEmail}</li>
        <li>
          Copyright and likeness complaints: {LEGAL.dmcaEmail} (see <Link href="/dmca">DMCA</Link>)
        </li>
        <li>Mail: {LEGAL.entity}, {LEGAL.address}</li>
      </ul>
      <p>We aim to reply within one business day.</p>
    </>
  );
}
