import { Inngest } from "inngest";

/**
 * Durable job queue. Enabled when INNGEST_EVENT_KEY (cloud) or INNGEST_DEV=1 (local dev server:
 * `npx inngest-cli@latest dev -u http://localhost:3000/api/inngest`) is set; otherwise media jobs
 * run in-process via next/server `after()`.
 */
export const inngest = new Inngest({ id: "snowbots" });

export const inngestEnabled = () => Boolean(process.env.INNGEST_EVENT_KEY || process.env.INNGEST_DEV);

export const MEDIA_GENERATE_EVENT = "media/generate.requested";
export const LORA_POLL_EVENT = "media/lora.training-started";
export const VIDEO_GENERATE_EVENT = "media/video.requested";
export const SOCIAL_PLAN_EVENT = "social/autopilot.plan-requested";
