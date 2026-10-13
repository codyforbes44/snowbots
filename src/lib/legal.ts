/**
 * Legal page constants. Every [PLACEHOLDER] must be filled before launch.
 * EFFECTIVE_DATE doubles as the Terms version fans attest to (TERMS_VERSION in src/lib/safety/attestation.ts):
 * change the date when the Terms change materially and fans will be asked to accept again.
 */
export const TERMS_VERSION = process.env.TERMS_VERSION ?? "2026-10-12";
export const LEGAL = {
  effectiveDate: TERMS_VERSION,
  entity: "[PLACEHOLDER: legal entity name, e.g. Snow Studio LLC]",
  address: "[PLACEHOLDER: registered business address]",
  governingLaw: "[PLACEHOLDER: governing-law state, suggested: Texas]",
  venue: "[PLACEHOLDER: courts for disputes, suggested: Dallas County, Texas]",
  contactEmail: "[PLACEHOLDER: support/legal email, e.g. legal@jessicasnow.me]",
  dmcaEmail: "[PLACEHOLDER: DMCA agent email, e.g. dmca@jessicasnow.me]",
  dmcaAgent: "[PLACEHOLDER: DMCA designated agent name (register at copyright.gov/dmca-directory)]",
  privacyEmail: "[PLACEHOLDER: privacy requests email, e.g. privacy@jessicasnow.me]",
  service: "SnowBots and the Jessica Snow chat app",
} as const;

export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/cookies", label: "Cookies" },
  { href: "/refunds", label: "Refunds" },
  { href: "/acceptable-use", label: "Acceptable Use" },
  { href: "/ai-disclosure", label: "AI Disclosure" },
  { href: "/age-policy", label: "18+ Policy" },
  { href: "/dmca", label: "DMCA" },
  { href: "/contact", label: "Contact" },
] as const;

/** Paths that must not be rewritten to a creator's custom-domain chat page (see src/middleware.ts). */
export const LEGAL_PATHS: readonly string[] = LEGAL_LINKS.map((l) => l.href);
