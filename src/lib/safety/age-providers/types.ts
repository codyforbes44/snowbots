/**
 * Age-assurance provider interface. SnowBots stores only the outcome (verified/failed, method,
 * timestamp), never documents, selfies or dates of birth: those stay with the vendor.
 *
 * Adding a vendor (Yoti, Persona, VerifyMy, ...) = one file implementing this interface plus
 * a line in ../age.ts `PROVIDERS`.
 */
export type AgeOutcome = "verified" | "failed" | "pending";

export type AgeResult = {
  /** Our check id (preferred) or the vendor's session reference. */
  checkId?: string;
  providerRef?: string;
  outcome: AgeOutcome;
  /** e.g. "facial_age_estimation", "id_document", "credit_card", "dev_mock" */
  method?: string;
};

export interface AgeProvider {
  id: string;
  label: string;
  /** Create a vendor session and return where to send the user. */
  start(input: { checkId: string; endUserId: string; returnUrl: string; webhookUrl: string }): Promise<{ redirectUrl: string; providerRef?: string }>;
  /**
   * Authenticate and parse a vendor webhook/callback. MUST verify the vendor signature;
   * return null for anything unauthenticated or irrelevant.
   */
  parseWebhook(req: Request): Promise<AgeResult | null>;
}
