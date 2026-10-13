import type { Metadata } from "next";
import { LegalHeading } from "@/components/legal-heading";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "DMCA & Copyright · SnowBots" };

export default function Page() {
  return (
    <>
      <LegalHeading title="DMCA & Copyright Policy" />
      <p>We respect intellectual property rights and respond to notices under the U.S. Digital Millennium Copyright Act (17 U.S.C. § 512).</p>
      <h2>Sending a takedown notice</h2>
      <p>Send a written notice to our designated agent that includes:</p>
      <ul>
        <li>Your physical or electronic signature.</li>
        <li>Identification of the copyrighted work you claim is infringed.</li>
        <li>The URL or other location of the allegedly infringing material.</li>
        <li>Your name, address, phone number and email.</li>
        <li>A statement that you have a good-faith belief the use is not authorized by the owner, its agent or the law.</li>
        <li>A statement, under penalty of perjury, that the notice is accurate and you are the owner or authorized to act for the owner.</li>
      </ul>
      <h2>Designated agent</h2>
      <p>
        {LEGAL.dmcaAgent}
        <br />
        {LEGAL.entity}, {LEGAL.address}
        <br />
        Email: {LEGAL.dmcaEmail}
      </p>
      <h2>Counter-notices</h2>
      <p>
        If your content was removed by mistake, you may send a counter-notice with the information required by 17 U.S.C. § 512(g)(3). We may restore the
        material after 10 to 14 business days unless the complainant files a court action.
      </p>
      <h2>Repeat infringers</h2>
      <p>We terminate accounts of repeat infringers in appropriate circumstances.</p>
      <h2>Likeness and deepfake complaints</h2>
      <p>If you believe content depicts you or someone you represent, email {LEGAL.dmcaEmail}; we review these reports with priority.</p>
    </>
  );
}
