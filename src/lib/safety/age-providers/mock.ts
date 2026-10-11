import type { AgeProvider } from "./types";

/**
 * Development-only simulator. Never available in production builds (see ageProvider()).
 * Sends the user to /age/mock where they can simulate a pass or a fail.
 */
export const mockAgeProvider: AgeProvider = {
  id: "mock",
  label: "Development simulator",
  async start({ checkId }) {
    return { redirectUrl: `/age/mock?check=${encodeURIComponent(checkId)}` };
  },
  async parseWebhook() {
    // The simulator completes checks through /api/age/mock (cookie-bound), not webhooks.
    return null;
  },
};
