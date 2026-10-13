import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms of Service · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Terms of Service" />
      <p>
        These Terms govern your use of {LEGAL.service} (the &quot;Service&quot;), operated by {LEGAL.entity}, {LEGAL.address} (&quot;we&quot;,
        &quot;us&quot;). By using the Service or confirming the 18+ prompt, you agree to these Terms, the{" "}
        <Link href="/privacy">Privacy Policy</Link>, the <Link href="/acceptable-use">Acceptable Use Policy</Link> and the{" "}
        <Link href="/refunds">Refund Policy</Link>.
      </p>
      <h2>1. Eligibility (18+)</h2>
      <p>
        You must be at least 18 years old (or the age of majority where you live, if higher). See the <Link href="/age-policy">18+ Policy</Link>.
        Some content may require additional age verification.
      </p>
      <h2>2. AI characters</h2>
      <p>
        Every character on the Service is fictional and powered by artificial intelligence. Replies and images are generated automatically, may be
        inaccurate, and are not statements by a real person. Do not rely on them for medical, legal, financial or other professional advice. See the{" "}
        <Link href="/ai-disclosure">AI Disclosure</Link>.
      </p>
      <h2>3. Accounts and access</h2>
      <ul>
        <li>Fans can chat without an account; we identify your browser with a cookie (see <Link href="/cookies">Cookies</Link>).</li>
        <li>Creator accounts need an email and password. Keep your credentials secure; you are responsible for activity on your account.</li>
        <li>We may suspend or end access for violations of these Terms or to protect users, the Service or third parties.</li>
      </ul>
      <h2>4. Credits, purchases and subscriptions</h2>
      <p>
        Some features (for example photos) use virtual credits. Credits have no cash value, are not transferable, cannot be exchanged for money, and
        may expire if the Service ends. Paid credits and subscriptions, when offered, are covered by the <Link href="/refunds">Refund Policy</Link>.
        Prices and features may change; changes will not affect purchases already completed.
      </p>
      <h2>5. Your content and conduct</h2>
      <p>
        You keep any rights you have in what you send. You grant us a worldwide, non-exclusive, royalty-free license to host, process and use your
        messages to operate, secure and improve the Service (including sending them to our AI providers). You must follow the{" "}
        <Link href="/acceptable-use">Acceptable Use Policy</Link>; we may moderate, block or remove content.
      </p>
      <h2>6. Our content</h2>
      <p>
        The Service, characters (including &quot;Jessica Snow&quot;), names, logos and generated media are owned by us or our licensors. You get a
        personal, non-commercial, revocable license to view generated content inside the Service. Copyright complaints: <Link href="/dmca">DMCA</Link>.
      </p>
      <h2>7. Disclaimers</h2>
      <p>
        THE SERVICE IS PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT WARRANTIES OF ANY KIND, TO THE FULLEST EXTENT PERMITTED BY LAW.
      </p>
      <h2>8. Limitation of liability</h2>
      <p>
        TO THE FULLEST EXTENT PERMITTED BY LAW, WE ARE NOT LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL OR CONSEQUENTIAL DAMAGES, AND OUR TOTAL LIABILITY IS
        LIMITED TO THE GREATER OF THE AMOUNT YOU PAID US IN THE 12 MONTHS BEFORE THE CLAIM OR US$50.
      </p>
      <h2>9. Indemnity</h2>
      <p>You will indemnify us against claims arising from your misuse of the Service or violation of these Terms.</p>
      <h2>10. Governing law and disputes</h2>
      <p>
        These Terms are governed by the laws of {LEGAL.governingLaw}, without regard to conflict-of-laws rules. Disputes will be resolved in{" "}
        {LEGAL.venue}, except where consumer law in your country gives you the right to bring claims locally.
      </p>
      <h2>11. Changes</h2>
      <p>
        We may update these Terms. The effective date above shows the current version; when we make material changes we will ask you to accept them
        again before you continue chatting.
      </p>
      <h2>12. Contact</h2>
      <p>
        {LEGAL.entity} · {LEGAL.address} · {LEGAL.contactEmail}. See also <Link href="/contact">Contact</Link>.
      </p>
    </>
  );
}
