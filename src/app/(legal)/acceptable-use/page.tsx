import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Acceptable Use Policy · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Acceptable Use Policy" />
      <p>To keep the Service safe, you must not use it to create, request or share:</p>
      <ul>
        <li>Any sexual or sexualized content involving minors, or characters presented as minors. Zero tolerance; we report to NCMEC and law enforcement.</li>
        <li>Non-consensual sexual content, sexual violence, or bestiality.</li>
        <li>Content depicting or impersonating real, identifiable people without their consent (including deepfakes).</li>
        <li>Harassment, threats, hate speech, or content that promotes violence or terrorism.</li>
        <li>Encouragement of self-harm or suicide.</li>
        <li>Illegal activity, fraud, scams, malware, or attempts to get personal data of others.</li>
        <li>Content that infringes intellectual property (see <Link href="/dmca">DMCA</Link>).</li>
        <li>Explicit sexual content on standard (non-mature) characters. Standard chats are SFW.</li>
      </ul>
      <h2>Platform abuse</h2>
      <ul>
        <li>No attempts to bypass safety systems, jailbreak characters, or extract system prompts.</li>
        <li>No scraping, automated access, credit farming, or circumventing rate limits.</li>
        <li>No reselling access or credits.</li>
      </ul>
      <h2>Moderation</h2>
      <p>
        Every message is screened by automated moderation, and generated images are checked before delivery. We may block messages, refuse to generate
        content, limit features, or suspend access. If a message suggests you may be in crisis, the character will step out of role and share support
        resources (in the US, call or text 988).
      </p>
      <h2>Reporting</h2>
      <p>Report content or users to {LEGAL.contactEmail}.</p>
    </>
  );
}
