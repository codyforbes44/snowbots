# ❄️ SnowBots

Creator platform for AI personas: launch in minutes, with memory, gamification, custom domains and safety built in.
See the full competitive review and roadmap in the project plan.

## Quick start

```bash
cp .env.example .env.local   # optional — runs in keyless dev mock mode without it
npm install
npm run dev
```

- Landing: http://localhost:3000
- Demo bot: http://localhost:3000/b/aurora
- Creator dashboard: http://localhost:3000/dashboard (sign up at `/signup`)
- Admin: http://localhost:3000/admin

No database setup needed: an embedded Postgres (PGlite) is created at `.data/pglite`.
Set `DATABASE_URL` to use Supabase/Neon/Cloud SQL instead.

## What's implemented (Phase 0 + MVP core)

| Area | Where |
|---|---|
| AI Persona Studio (one-line idea → full persona) | `src/lib/ai/persona-studio.ts`, `/dashboard/new` |
| Versioned personas + rollback, branding, publish | `src/lib/services/bots.ts`, `/dashboard/bots/[id]` |
| Streaming chat with routed models + fallback (OpenRouter) | `src/app/api/chat/route.ts`, `src/lib/ai/router.ts` |
| Long-term memory (extraction + hybrid recall) | `src/lib/services/memory.ts` |
| Gamification (XP, levels, streaks, affection) | `src/lib/services/gamification.ts` |
| Moderation (hard rules all tiers + OpenAI Moderation), crisis handling, AI disclosure | `src/lib/safety/moderation.ts`, `src/lib/ai/prompt.ts` |
| Custom domains (host → bot rewrite) | `src/middleware.ts`, `/d/[host]` |
| Creator analytics (users, messages, 7d active, blocked, daily chart) | `src/lib/services/analytics.ts` |

## Image generation (Phase A: Character Identity System)

| Piece | Where |
|---|---|
| Provider adapters: Black Forest Labs FLUX.2 (8 refs), fal.ai queue, keyless mock | `src/lib/media/providers/` |
| Router: job type × tier chains, env overrides, circuit breaker, no fallback after moderation | `src/lib/media/router.ts` |
| Art Director: canonical identity block, sheet shot list, structured prompts | `src/lib/media/art-director.ts` |
| Character sheet state machine (anchor → expand → approve → activate/avatar) | `src/lib/media/character-sheet.ts` |
| Job runner + storage (R2, private Vercel Blob, or local) | `src/lib/media/jobs.ts`, `src/lib/media/storage.ts` |
| Dashboard UI | `/dashboard/bots/[id]/look` |

Add `BFL_API_KEY` and/or `FAL_KEY` to `.env.local` for real FLUX.2 output (see `.env.example`).
Tests: `npm run test:media` (state machine E2E, credits + chat photo tests, provider contract tests against a fake API).

## In-chat photos (Phase B)

| Piece | Where |
|---|---|
| `send_photo` LLM tool (only offered when the bot has an active character sheet; disabled in crisis) | `src/app/api/chat/route.ts` |
| Chat photo service: moderation → rate limit → credit debit → identity-locked job (4 sheet refs) | `src/lib/media/chat-photo.ts` |
| Append-only credit ledger (welcome grant, advisory-locked debits, idempotent refunds) | `src/lib/services/credits.ts` |
| Durable jobs via Inngest (falls back to in-process `after()`) + single settle hook (refund on failure) | `src/lib/jobs/`, `src/lib/media/dispatch.ts`, `src/lib/media/settle.ts` |
| Owner-only photo status API + polling photo bubble, credit balance in chat header | `/api/photos/[id]`, `src/components/chat-photo.tsx` |

Try it keyless: activate a character sheet on a bot, open its chat and ask for "a selfie".

## Quality, scale & monetization (Phase C)

| Piece | Where |
|---|---|
| Per-character **identity LoRA** on fal (zip approved refs + trigger captions → `flux-2-trainer-v2`); standard photos then route to `flux-2/lora` first, premium keeps BFL first | `src/lib/media/lora.ts`, `router.ts` |
| **Edits** ("same pic but in a red dress") via `edit_photo` tool — refs = [last photo, identity anchor] | `src/lib/media/chat-photo.ts` |
| **xAI Grok Imagine** adapter (generations + multi-ref edits) as last-resort fallback | `src/lib/media/providers/xai.ts` |
| **Upscaling** (fal SeedVR2, best-effort) + JPEG normalization | `src/lib/media/postprocess.ts` |
| **Provenance**: IPTC `trainedAlgorithmicMedia` XMP on every image; **C2PA** Content Credentials when a cert is configured | `postprocess.ts`, `c2pa.ts` |
| **Blur-unlock paywall**: free (daily-capped) locked photos with irreversible blurred previews; pay credits to reveal; owner-only private image route | `/api/photos/[id]/image`, `/api/photos/[id]/unlock` |
| Creator controls: pricing model, unlock price, daily cap, LoRA training, live photo route | `/dashboard/bots/[id]/look` |

## Video, DMs, social & knowledge (Phase D)

| Piece | Where |
|---|---|
| **Image-to-video** (`send_video` tool): animates the user's last photo, fal Kling v3 → xAI Grok Imagine fallback, async poll, pay-upfront + refund on failure/moderation, SFW tiers only | `src/lib/media/video.ts`, `providers/video.ts` |
| Shared chat turn pipeline (web + DM channels) | `src/lib/chat/engine.ts` |
| **ManyChat DMs** (Instagram/Messenger/WhatsApp/Telegram): Dynamic Block webhook with per-bot Bearer secret, subscriber→user mapping, signed "continue on web" deep links, async media push within Meta's 24h window | `/api/channels/manychat/[botId]`, `src/lib/channels/manychat.ts`, `/api/link` |
| **SnowBots ManyChat App** (one-click connect): creator pastes a signed connect code at install → App Key handshake; "Reply as my SnowBots character" flow action, replies pushed with the App Key | `src/lib/channels/manychat-app.ts`, `/api/channels/manychat/app/*`, `scripts/manychat-manifest.ts` |
| **Zernio social autopilot**: weekly LLM-planned SFW posts rendered with the character sheet, approval queue, idempotent scheduling in creator timezone, AI disclosure | `src/lib/social/*`, Inngest `autopilotWeekly` |
| **Firecrawl**: "build a persona from a website" + per-bot knowledge base (chunked, full-text recalled, fenced as untrusted), SSRF guard | `src/lib/knowledge/*`, `/dashboard/new` |
| Sealed (AES-GCM) per-creator API keys, signed media URLs | `src/lib/security.ts` |
| Creator setup UI | `/dashboard/bots/[id]/growth` |

All of it runs keyless in mock/dry-run mode. Tests: `npm run test:media` (`scripts/test-phase-d.ts`).

## Image quality gate

Every user-facing image (chat photos, edits, social posts) is graded by a vision model through OpenRouter (Gemini 2.5 Flash by default). The grader checks hands, eyes, stray text/logos and whether the image matches the request, and also judges whether the subject appears to be an adult. If an image scores below 7/10, it's regenerated once with a fresh seed and the better image ships. An image where the subject may not appear to be an adult is blocked. A grader outage never fails a job. Every prompt now forces plain, unbranded clothing (`NO_TEXT_RULE`). Scores are shown on the Look page. Code: `src/lib/media/qa.ts`. Tests: `scripts/test-qa.ts`.

## Mature tier (Phase E) — fails closed

| Piece | Where |
|---|---|
| Vendor-neutral **age assurance** (stores outcome only, never ID/selfies/DOB), age gate on Mature chat pages, server-side 403 before any model call, 365-day TTL, replay-safe completion, open-redirect guard, dev simulator refused in production | `src/lib/safety/age.ts`, `age-providers/*`, `/api/age/*`, `/age/mock` |
| Creator **Content rating** control (needs the tier configured + an attestation; switching to Mature turns off DMs/autopilot) | bot page → Content rating |
| **Comfy Cloud** adapter (API v2: jobs/poll/assets; workflow files with placeholders; always-on age-regression negative prompt; moderation → no fallback) | `providers/comfy.ts`, `comfy-workflows/` |
| Mature routing isolation: `MEDIA_CHAIN_MATURE` accepts only adult-permitted providers (comfy) | `src/lib/media/router.ts` |
| Image-level moderation hook for Mature outputs: no vendor configured, or a vendor error, means the image is blocked | `src/lib/safety/mature-image.ts` |
| Mature media served only to age-verified owners, never via shareable links | `/api/photos/[id]/image` |

Mature unlocks only when **all** of these are set: an age vendor, adult-permitted chat models, and, for images, Comfy plus an image-moderation vendor. HotAPI is not integrated (pending vetting). Tests: `scripts/test-age.ts`, `scripts/test-phase-e.ts`.

## Accounts, admin & build-image gallery

| Area | Where |
|---|---|
| Email + password auth (scrypt, DB sessions, httpOnly cookie), verify email, forgot/reset, change password | `src/lib/auth/*`, `src/app/(auth)/*`, `/dashboard/account` |
| Creators own their bots; every dashboard action checks bot ownership **and** that child ids (asset/sheet/post) belong to that bot | `src/lib/auth/guards.ts` |
| First admin: set `ADMIN_EMAILS`, open `/setup`, click the emailed link (works only while no admin exists) | `src/lib/auth/accounts.ts` |
| Admin dashboard: overview + system status, users (invite/role/disable/verify/reset/sign-out/delete), all bots (reassign owner, publish), all media incl. private (filters, QA/face badges, takedown), build images, audit log | `/admin` |
| Build images: test/smoke images & videos imported via an HMAC-signed endpoint | `npm run import:build-media -- --target <url>` |
| Email via Resend (`RESEND_API_KEY`, `EMAIL_FROM`); without a key, links are printed to the server log | `src/lib/email/index.ts` |

Tests: `npm run test:auth`.

## Next up (Phase 1 remainder)
Orgs/teams · Stripe Billing/Connect paywalls & credits · PostHog events/A-B tests · Upstash rate limiting ·
Cloudflare for SaaS domain verification · Langfuse tracing/evals · Playwright E2E.

## Jessica Snow bot

Persona data lives in `src/lib/personas/jessica.ts` (from `persona/knowledge_base.md` and
`persona/canonical_look_v2.md`): Florida-born, UF alum, lives in Dallas (never LA); look v2 is
jet-black hair, green eyes and freckles. The seed is idempotent:

```bash
# Local (PGlite; stop the dev server first)
npm run seed:jessica -- --publish
# Production (Neon): pull prod env locally, then run once
vercel env pull .env.production.local --environment=production
npx tsx --conditions=react-server --env-file=.env.production.local scripts/seed-jessica.ts --publish --owner=you@example.com
# Optional: also import jessicasnow.me / snowglo.me pages (skips any page mentioning Los Angeles or the v1 look)
#   add --crawl
npm run test:jessica   # seed idempotency, persona prompt, mock chat, credit caps, rate limit
```

The seed adds an inactive v2 character sheet (text only). Next step: generate and approve an anchor
on the bot's Look page (or `scripts/seed-demo-sheet.ts jessica`), then train the LoRA.
