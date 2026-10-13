import { anonMessagesLeft, getFanContext } from "@/lib/fan/accounts";
import { LegalFooter } from "@/components/legal-footer";
import { notFound } from "next/navigation";
import type { Message } from "ai";
import { ChatClient } from "@/components/chat-client";
import type { BotWithVersion } from "@/lib/services/bots";
import { getHistory, getOrCreateConversation } from "@/lib/services/conversations";
import { track } from "@/lib/services/analytics";
import { isMockMode } from "@/lib/ai/router";
import { pricingFor } from "@/lib/media/chat-photo";
import { isAgeVerified, matureReadiness } from "@/lib/safety/age";
import { isAttested } from "@/lib/safety/attestation";

/** Shared renderer for /b/[slug] and custom-domain /d/[host] routes. */
export async function BotChatPage({ bot, returnPath }: { bot: BotWithVersion | null; returnPath: string }) {
  if (!bot || !bot.published) notFound();

  const fan = await getFanContext();
  const uid = fan.endUserId;

  // 18+ self-attestation + Terms: required before the first chat (and before any Mature age check).
  if (!(await isAttested(uid))) {
    return <AttestationGate name={bot.name} returnPath={returnPath} />;
  }

  // Mature characters: nothing (not even history) renders until the visitor is a verified adult.
  if (bot.contentTier === "mature") {
    const readiness = matureReadiness();
    if (!readiness.ready) notFound();
    if (!(await isAgeVerified(uid))) {
      return <AgeGate name={bot.name} returnPath={returnPath} />;
    }
  }
  let history: Message[] = [];
  if (uid) {
    const conv = await getOrCreateConversation(bot.id, uid).catch(() => null);
    if (conv) {
      history = (await getHistory(conv.id, 50)).map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        // Re-hydrate stored photo attachments as completed tool invocations so the UI renders them.
        toolInvocations: m.attachments?.length
          ? m.attachments.map((photoId) => ({
              state: "result" as const,
              toolCallId: `hist_${photoId}`,
              toolName: "send_photo",
              args: {},
              result: { ok: true, photoId },
            }))
          : undefined,
      }));
    }
    await track(bot.id, uid, "chat_opened");
  }

  return (
    <ChatClient
      bot={{
        id: bot.id,
        name: bot.name,
        tagline: bot.tagline,
        avatarUrl: bot.avatarUrl,
        theme: bot.theme,
        greeting: bot.version.persona.greeting,
        unlockCost: pricingFor(bot).unlockCost,
      }}
      initialMessages={history}
      fan={{ loggedIn: fan.loggedIn, anonLeft: fan.loggedIn ? null : await anonMessagesLeft(fan.deviceId), returnPath }}
      mockMode={isMockMode()}
    />
  );
}

function AgeGate({ name, returnPath }: { name: string; returnPath: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center p-6">
      <div className="card w-full p-6 text-center">
        <p className="text-xs uppercase tracking-wide text-muted">18+ · Verified adults only</p>
        <h1 className="mt-2 text-xl font-semibold">{name}</h1>
        <p className="mt-3 text-sm text-muted">
          This character contains mature themes. Confirm you&apos;re an adult with a quick age check. It takes under a minute, and we
          only keep the result, never your ID or photos.
        </p>
        <form action="/api/age/start" method="post" className="mt-6">
          <input type="hidden" name="returnPath" value={returnPath} />
          <button className="btn-primary w-full">Verify my age</button>
        </form>
        <p className="mt-4 text-xs text-muted">All characters are fictional adults (25+).</p>
        <div className="mt-4">
          <LegalFooter compact />
        </div>
      </div>
    </main>
  );
}

function AttestationGate({ name, returnPath }: { name: string; returnPath: string }) {
  return (
    <main className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" role="dialog" aria-modal="true" aria-labelledby="attest-title">
      <div className="card w-full max-w-md p-6 text-center">
        <p className="text-xs uppercase tracking-wide text-muted">Adults only · 18+</p>
        <h1 id="attest-title" className="mt-2 text-xl font-semibold">Before you chat with {name}</h1>
        <p className="mt-3 text-sm text-muted">
          {name} is an AI character. This chat is for adults. Please confirm you&apos;re at least 18 years old and agree to the Terms.
        </p>
        <form action="/api/attest" method="post" className="mt-6 space-y-4 text-left">
          <input type="hidden" name="returnPath" value={returnPath} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="terms" required className="mt-0.5" />
            <span>
              I&apos;m 18 or older and I agree to the{" "}
              <a href="/terms" target="_blank" rel="noopener" className="underline">
                Terms
              </a>{" "}
              and have read the{" "}
              <a href="/privacy" target="_blank" rel="noopener" className="underline">
                Privacy Policy
              </a>
              .
            </span>
          </label>
          <div className="flex gap-3">
            <button name="decision" value="yes" className="btn-primary flex-1">
              Yes, I&apos;m 18+
            </button>
            <button name="decision" value="no" formNoValidate className="btn-ghost flex-1">
              No
            </button>
          </div>
        </form>
        <div className="mt-4">
          <LegalFooter compact />
        </div>
      </div>
    </main>
  );
}
