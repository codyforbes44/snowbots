"use client";

import { LegalFooter } from "@/components/legal-footer";
import { useChat } from "ai/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "ai";
import { ChatPhoto, PhotoNotice } from "./chat-photo";
import { FanSignIn } from "./fan-sign-in";

type Relationship = { xp: number; level: number; affection: number; streakDays: number; nextLevelXp: number };

type Props = {
  bot: {
    id: string;
    name: string;
    tagline: string;
    avatarUrl: string | null;
    theme: { primary: string; background: string };
    greeting: string;
    unlockCost: number;
  };
  initialMessages: Message[];
  mockMode: boolean;
  fan: { loggedIn: boolean; anonLeft: number | null; returnPath: string };
};

export function ChatClient({ bot, initialMessages, mockMode, fan }: Props) {
  const [anonLeft, setAnonLeft] = useState<number | null>(fan.anonLeft);
  const [state, setState] = useState<{ relationship: Relationship | null; memories: string[]; balance: number | null }>({
    relationship: null,
    memories: [],
    balance: null,
  });
  const [showMemories, setShowMemories] = useState(false);
  const [levelUp, setLevelUp] = useState<number | null>(null);
  const prevLevel = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const refreshState = useCallback(async () => {
    // Post-processing (XP, memory) runs after the stream; give it a beat.
    await new Promise((r) => setTimeout(r, 600));
    const res = await fetch(`/api/bots/${bot.id}/state`, { cache: "no-store" });
    if (!res.ok) return;
    const next = await res.json();
    const lvl = next.relationship?.level ?? null;
    if (prevLevel.current !== null && lvl && lvl > prevLevel.current) {
      setLevelUp(lvl);
      setTimeout(() => setLevelUp(null), 3500);
    }
    prevLevel.current = lvl;
    if (!fan.loggedIn && typeof next.anonLeft === "number") setAnonLeft(next.anonLeft);
    setState(next);
  }, [bot.id, fan.loggedIn]);

  useEffect(() => {
    refreshState();
  }, [refreshState]);

  const greeting = { id: "greeting", role: "assistant" as const, content: bot.greeting };
  const { messages, input, handleInputChange, handleSubmit, status, error } = useChat({
    api: "/api/chat",
    initialMessages: [greeting, ...initialMessages],
    experimental_prepareRequestBody: ({ messages }) => ({
      botId: bot.id,
      message: messages[messages.length - 1]?.content ?? "",
    }),
    onFinish: () => refreshState(),
  });

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const rel = state.relationship;
  const levelFloor = rel ? 50 * (rel.level - 1) ** 2 : 0;
  const pct = rel ? Math.min(100, ((rel.xp - levelFloor) / Math.max(1, rel.nextLevelXp - levelFloor)) * 100) : 0;
  const busy = status === "submitted" || status === "streaming";
  const loginWall = !fan.loggedIn && (anonLeft === 0 || Boolean(error?.message.includes("login_required")));

  return (
    <div
      className="flex h-dvh flex-col"
      style={
        {
          "--accent": bot.theme.primary,
          background: `radial-gradient(900px 500px at 50% -20%, ${bot.theme.primary}33, transparent 60%), ${bot.theme.background}`,
        } as React.CSSProperties
      }
    >
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3 backdrop-blur">
        <div
          className="grid h-10 w-10 place-items-center rounded-full text-lg font-bold text-slate-950"
          style={{ background: bot.theme.primary }}
        >
          {bot.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={bot.avatarUrl} alt={bot.name} className="h-10 w-10 rounded-full object-cover" />
          ) : (
            bot.name[0]
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold">{bot.name}</h1>
          <p className="truncate text-xs text-muted">{bot.tagline}</p>
        </div>
        {rel && (
          <div className="hidden w-48 sm:block" title={`${rel.xp} XP`}>
            <div className="mb-1 flex justify-between text-[11px] text-muted">
              <span>Level {rel.level}</span>
              <span>🔥 {rel.streakDays}d</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full bg-accent transition-all duration-700" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
        {state.balance !== null && (
          <span className="rounded-full border border-white/10 px-3 py-1.5 text-xs" title="Credits (photos cost credits)">
            💎 {state.balance}
          </span>
        )}
        <a href="/account" className="btn-ghost px-3 py-1.5 text-xs" title={fan.loggedIn ? "Your account" : "Sign in"}>
          {fan.loggedIn ? "👤" : "Sign in"}
        </a>
        <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setShowMemories((s) => !s)}>
          🧠 {state.memories.length}
        </button>
      </header>

      {mockMode && (
        <div className="bg-amber-500/10 px-4 py-1.5 text-center text-xs text-amber-300">
          Dev mock mode — set OPENROUTER_API_KEY for real AI replies.
        </div>
      )}

      {!fan.loggedIn && !loginWall && anonLeft !== null && anonLeft <= 5 && (
        <div className="bg-white/5 px-4 py-1.5 text-center text-xs text-muted" data-testid="anon-banner">
          {anonLeft} free message{anonLeft === 1 ? "" : "s"} left. <a href="/account" className="underline">Sign in</a> to keep chatting and save
          your history.
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto flex max-w-2xl flex-col gap-3">
            {messages.map((m) => (
              <div key={m.id} className={`flex flex-col gap-2 ${m.role === "user" ? "items-end" : "items-start"}`}>
                {m.content && (
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      m.role === "user" ? "bg-accent text-slate-950" : "border border-white/10 bg-white/5"
                    }`}
                  >
                    {m.content}
                  </div>
                )}
                {m.toolInvocations?.map((t) => {
                  if (t.toolName !== "send_photo" && t.toolName !== "edit_photo" && t.toolName !== "send_video") return null;
                  const kind = t.toolName === "send_video" ? "video" : "photo";
                  if (t.state !== "result") {
                    return <ChatPhoto key={t.toolCallId} photoId="" botName={bot.name} kind={kind} pending />;
                  }
                  const r = t.result as { ok: boolean; photoId?: string; reason?: string; balance?: number; cost?: number; unlockCost?: number };
                  return r.ok && r.photoId ? (
                    <ChatPhoto
                      key={t.toolCallId}
                      photoId={r.photoId}
                      botName={bot.name}
                      kind={kind}
                      unlockCost={r.unlockCost ?? bot.unlockCost}
                      onBalance={(balance) => setState((s) => ({ ...s, balance }))}
                    />
                  ) : (
                    <PhotoNotice key={t.toolCallId} reason={r.reason ?? "error"} balance={r.balance} cost={r.cost} />
                  );
                })}
              </div>
            ))}
            {status === "submitted" && (
              <div className="w-16 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-center text-muted">
                <span className="animate-pulse">•••</span>
              </div>
            )}
            {error && !loginWall && (
              <p className="text-center text-xs text-red-400">
                {error.message.includes("age_attestation_required")
                  ? "Please confirm you're 18+ to keep chatting. Reload the page to continue."
                  : "Something went wrong. Please try again."}
              </p>
            )}
          </div>
        </div>

        {/* Memory drawer */}
        {showMemories && (
          <aside className="absolute inset-y-0 right-0 w-72 overflow-y-auto border-l border-white/10 bg-black/60 p-4 backdrop-blur">
            <h2 className="mb-2 text-sm font-semibold">What {bot.name} remembers</h2>
            {state.memories.length === 0 ? (
              <p className="text-xs text-muted">Nothing yet — tell {bot.name} about yourself!</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {state.memories.map((m) => (
                  <li key={m} className="rounded-lg bg-white/5 px-3 py-2">
                    {m}
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}

        {levelUp && (
          <div className="pointer-events-none absolute inset-x-0 top-6 flex justify-center">
            <div className="animate-bounce rounded-full bg-accent px-5 py-2 text-sm font-semibold text-slate-950 shadow-lg">
              ✨ Level {levelUp} unlocked!
            </div>
          </div>
        )}
      </div>

      {loginWall && (
        <div className="border-t border-white/10 p-4" data-testid="login-wall">
          <div className="mx-auto max-w-md text-center">
            <p className="text-sm font-medium">Sign in to keep chatting with {bot.name}</p>
            <p className="mt-1 text-xs text-muted">Free, no password. We&apos;ll email you a link, and your chat and progress come with you.</p>
            <div className="mt-3">
              <FanSignIn returnPath={fan.returnPath} compact cta="Send link" />
            </div>
          </div>
        </div>
      )}

      {/* Composer */}
      <form onSubmit={handleSubmit} className={`border-t border-white/10 p-3 ${loginWall ? "hidden" : ""}`}>
        <div className="mx-auto flex max-w-2xl gap-2">
          <input
            className="input flex-1 rounded-full px-4 py-3"
            value={input}
            onChange={handleInputChange}
            placeholder={`Message ${bot.name}…`}
            maxLength={4000}
            autoFocus
          />
          <button className="btn-primary rounded-full px-5" disabled={busy || !input.trim()}>
            Send
          </button>
        </div>
        <p className="mt-2 text-center text-[10px] text-muted">
          {bot.name} is an AI character. Responses are generated and may be inaccurate.
        </p>
        <LegalFooter compact />
      </form>
    </div>
  );
}
