import type { Metadata } from "next";
import Link from "next/link";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Refund Policy · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="Refund Policy" />
      <p>
        Paid credits and subscriptions are not on sale yet. This policy will apply once they are. Free welcome credits have no cash value and are not
        refundable.
      </p>
      <h2>Credit packs</h2>
      <ul>
        <li>Unused credit packs can be refunded within 14 days of purchase if none of the pack has been spent.</li>
        <li>Credits already spent on photos, videos or unlocks are not refundable, except as below.</li>
        <li>If a photo or video fails to generate, the credits are returned to your balance automatically.</li>
      </ul>
      <h2>Subscriptions</h2>
      <ul>
        <li>Cancel any time; you keep access until the end of the paid period. We do not give partial-period refunds unless required by law.</li>
        <li>If you are charged for a renewal you did not intend, contact us within 7 days and we will refund it if the period has not been used.</li>
      </ul>
      <h2>EU/UK consumers</h2>
      <p>
        By starting to use digital content (spending credits or using subscription features) immediately, you agree that you lose the 14-day right of
        withdrawal for the part already supplied.
      </p>
      <h2>Chargebacks and abuse</h2>
      <p>Please contact us before filing a chargeback. Accounts with fraudulent purchases or chargebacks may lose paid features and credits.</p>
      <h2>How to request a refund</h2>
      <p>
        Email {LEGAL.contactEmail} with your purchase receipt or ID. Approved refunds go back to the original payment method, usually within 5 to 10
        business days. See also the <Link href="/terms">Terms</Link>.
      </p>
    </>
  );
}
