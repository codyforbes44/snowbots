import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Privacy Policy · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Privacy Policy" />
      <p>
        This policy explains what {LEGAL.entity} (&quot;we&quot;) collects when you use {LEGAL.service}, why, who we share it with, and your rights.
        We do not sell your personal information and do not share it for cross-context behavioral advertising.
      </p>
      <h2>1. What we collect</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Data</th>
            <th scope="col">Why</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Anonymous fan ID cookie (<code>sb_uid</code>)</td>
            <td>Recognize your browser so your chats, memories, XP and credits persist.</td>
          </tr>
          <tr>
            <td>Chat messages and generated replies, photos and videos you request</td>
            <td>Provide the conversation and show your history.</td>
          </tr>
          <tr>
            <td>&quot;Memories&quot; the character extracts from your chats (e.g. your name, preferences)</td>
            <td>Personalize future conversations.</td>
          </tr>
          <tr>
            <td>Relationship/XP state, credit balance and ledger, usage events (e.g. chat opened, photo requested)</td>
            <td>Gamification, billing, analytics and abuse prevention.</td>
          </tr>
          <tr>
            <td>18+ confirmation: timestamp and Terms version; age-check outcome (if you complete a verification)</td>
            <td>Legal compliance. We only store the outcome, never your ID documents or selfies.</td>
          </tr>
          <tr>
            <td>IP address and request headers</td>
            <td>Security, rate limiting and capping free welcome credits. Used transiently, not stored in our database.</td>
          </tr>
          <tr>
            <td>
              Fan accounts (optional): your email address, when it was verified and last used to sign in, sign-in links (stored only as hashes, expire
              after 15 minutes, single use), fan session tokens (stored as hashes) with your browser user agent, and which of your devices are linked
              to the account
            </td>
            <td>Passwordless sign-in, keeping your chats and credits across devices, granting the one-time welcome credits, and abuse prevention.</td>
          </tr>
          <tr>
            <td>A keyed hash of your email address (not reversible without our secret key)</td>
            <td>Making sure each email gets the free welcome credits only once. Kept after account deletion for that purpose only.</td>
          </tr>
          <tr>
            <td>Creator accounts: email, password hash (scrypt), session tokens (stored as hashes) with your browser user agent, audit log entries</td>
            <td>Sign-in, account security and admin auditing.</td>
          </tr>
          <tr>
            <td>DM channel identifiers (e.g. ManyChat subscriber ID) if you chat via Instagram, Messenger or another DM channel</td>
            <td>Reply to you in that channel and link it to the web chat.</td>
          </tr>
          <tr>
            <td>Payment records (future): purchase IDs and amounts from our payment processor. We never see full card numbers.</td>
            <td>Process purchases, refunds and taxes.</td>
          </tr>
        </tbody>
      </table>
      <p>Messages are screened by automated moderation for safety. Do not share sensitive information (health, financial, government IDs) in chats.</p>
      <h2>2. Service providers we share data with</h2>
      <p>We share only what each provider needs to run the Service, under contracts that limit their use of it:</p>
      <ul>
        <li><strong>OpenRouter</strong> and the AI model providers it routes to: chat messages and context, to generate replies.</li>
        <li><strong>OpenAI</strong> (Moderation API): message text, for safety screening.</li>
        <li><strong>fal.ai, Black Forest Labs, xAI</strong> (and Comfy Cloud if enabled): image/video prompts, to generate media.</li>
        <li><strong>Vercel</strong>: hosting, logs and file storage (Vercel Blob). <strong>Cloudflare R2</strong> if configured for media storage.</li>
        <li><strong>Neon</strong>: our Postgres database.</li>
        <li><strong>Resend</strong>: transactional email (fan sign-in links, creator verification and password reset): your email address and the message.</li>
        <li><strong>Inngest</strong>: background job processing.</li>
        <li><strong>ManyChat</strong> (and Meta platforms): if you chat with a character by DM.</li>
        <li><strong>Upstash</strong>: rate-limit counters keyed by ID or IP, if enabled.</li>
        <li><strong>Firecrawl</strong> and <strong>Zernio</strong>: creator tools (website import, social scheduling); they do not receive fan chats.</li>
        <li>Payment processor (future): payment details you enter at checkout.</li>
      </ul>
      <p>We may also disclose data to comply with law, enforce our Terms, or protect safety, and in a merger or acquisition.</p>
      <h2>3. Retention</h2>
      <p>
        We keep chats, memories and account data while your account or fan ID is active and delete or anonymize them on request or after{" "}
        [PLACEHOLDER: retention period, e.g. 24 months of inactivity]. Payment records are kept as required by tax law.
      </p>
      <p>
        <strong>Deleting your fan account:</strong> signed-in fans can delete their account at any time from the{" "}
        <Link href="/account">Account</Link> page. This immediately deletes your chats, memories, relationship progress, photo and video records,
        usage events, age-check records, DM channel links, sessions and sign-in links on every linked device, removes your email from our records,
        and forfeits any remaining credits. The credit ledger is kept in anonymized form (no longer linked to you) as a financial record, and the
        keyed email hash described above is kept to prevent repeat welcome credits. Unused sign-in links are deleted within 24 hours of expiring.
      </p>
      <h2>4. Your rights (GDPR, UK GDPR, CCPA/CPRA and similar laws)</h2>
      <ul>
        <li>Access, correct, delete or export your personal data.</li>
        <li>Object to or restrict processing; withdraw consent where processing relies on consent.</li>
        <li>California residents: know, delete, correct, and opt out of sale/sharing (we do not sell or share), and limit use of sensitive personal information. We will not discriminate against you for exercising these rights.</li>
        <li>Complain to your local data protection authority.</li>
      </ul>
      <p>
        To make a request, email {LEGAL.privacyEmail} and include your account email (or, if you never signed in, describe the browser you used). We may verify
        your request and will respond within 30 days (45 days for California requests).
      </p>
      <h2>5. Legal bases (EEA/UK)</h2>
      <p>
        Contract (providing the Service), legitimate interests (security, abuse prevention, improving the Service), legal obligation (age and tax
        compliance) and consent (where we ask for it).
      </p>
      <h2>6. International transfers</h2>
      <p>Our providers process data in the United States and elsewhere, using Standard Contractual Clauses or equivalent safeguards where required.</p>
      <h2>7. Children</h2>
      <p>The Service is for adults only. We do not knowingly collect data from anyone under 18; if we learn we have, we delete it.</p>
      <h2>8. Security</h2>
      <p>We use encryption in transit, hashed passwords and session tokens, access controls and rate limiting. No system is perfectly secure.</p>
      <h2>9. Contact</h2>
      <p>
        {LEGAL.entity}, {LEGAL.address} · {LEGAL.privacyEmail}. See also <Link href="/cookies">Cookies</Link>.
      </p>
    </>
  );
}
