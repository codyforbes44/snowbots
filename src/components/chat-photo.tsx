"use client";

import { useCallback, useEffect, useState } from "react";

type PhotoState = {
  status: "queued" | "running" | "succeeded" | "failed" | "blocked";
  url: string | null;
  previewUrl?: string | null;
  locked?: boolean;
  aspectRatio?: string;
  kind?: string;
  mimeType?: string | null;
  posterUrl?: string | null;
};

type Props = {
  photoId: string;
  botName: string;
  pending?: boolean;
  unlockCost?: number;
  /** "video" while the tool call is still pending (before the first status fetch). */
  kind?: "photo" | "video";
  /** Called with the new balance after an unlock so the header can update. */
  onBalance?: (balance: number) => void;
};

/**
 * Polls an owner-scoped chat photo/video until it settles, then shows it — or, for blur-unlock bots,
 * shows the blurred preview with an unlock button.
 */
export function ChatPhoto({ photoId, botName, pending = false, unlockCost, kind = "photo", onBalance }: Props) {
  const [photo, setPhoto] = useState<PhotoState>({ status: "queued", url: null });
  const [loaded, setLoaded] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const fetchState = useCallback(async () => {
    const res = await fetch(`/api/photos/${photoId}`, { cache: "no-store" });
    if (!res.ok) return null;
    const next = (await res.json()) as PhotoState;
    setPhoto(next);
    return next;
  }, [photoId]);

  useEffect(() => {
    if (pending || !photoId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    // Photos: ~2 minutes; videos: ~12 minutes.
    const maxTries = kind === "video" ? 150 : 50;
    const poll = async () => {
      tries++;
      try {
        const next = await fetchState();
        if (cancelled) return;
        if (next && (next.status === "succeeded" || next.status === "failed" || next.status === "blocked")) return;
      } catch {
        /* transient; keep polling */
      }
      if (!cancelled && tries < maxTries) timer = setTimeout(poll, tries < 10 ? 2000 : kind === "video" ? 5000 : 3000);
    };
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [photoId, pending, fetchState, kind]);

  const unlock = async () => {
    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await fetch(`/api/photos/${photoId}/unlock`, { method: "POST" });
      const body = (await res.json()) as { ok: boolean; balance?: number; reason?: string; cost?: number };
      if (typeof body.balance === "number") onBalance?.(body.balance);
      if (res.status === 401) {
        setUnlockError("Sign in to unlock photos.");
        return;
      }
      if (!body.ok) {
        setUnlockError(body.reason === "insufficient_credits" ? `Not enough credits (${body.cost ?? unlockCost} needed).` : "Couldn't unlock right now.");
        return;
      }
      setLoaded(false);
      await fetchState();
    } finally {
      setUnlocking(false);
    }
  };

  const aspect = photo.aspectRatio === "2:3" ? "aspect-[2/3]" : "aspect-[4/5]";
  const isVideoKind = photo.kind === "video" || kind === "video";
  const noun = isVideoKind ? "video" : "photo";

  if (photo.status === "failed" || photo.status === "blocked") {
    return (
      <div className="w-60 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-muted">
        {isVideoKind ? "🎬" : "📷"} {photo.status === "blocked" ? `That ${noun} couldn't be created.` : `The ${noun} didn't come out.`} Any credits
        spent were refunded.
      </div>
    );
  }

  const src = photo.locked ? photo.previewUrl : photo.url;
  const playable = Boolean(src && photo.mimeType?.startsWith("video/"));
  return (
    <div className={`relative w-60 overflow-hidden rounded-2xl border border-white/10 bg-white/5 ${aspect}`}>
      {src && playable && (
        <video
          key={src}
          src={src}
          poster={photo.posterUrl ?? undefined}
          controls
          playsInline
          loop
          autoPlay
          muted
          onLoadedData={() => setLoaded(true)}
          className={`h-full w-full object-cover transition-opacity duration-500 ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
      {src && !playable && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={src}
          alt={photo.locked ? `Locked photo from ${botName}` : `${isVideoKind ? "Video" : "Photo"} from ${botName}`}
          onLoad={() => setLoaded(true)}
          className={`h-full w-full object-cover transition-opacity duration-500 ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
      {!loaded && (
        <div className="absolute inset-0 grid place-items-center">
          <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-white/10 via-white/5 to-white/10" />
          <span className="relative px-3 text-center text-xs text-muted">
            {isVideoKind ? `🎬 ${botName} is filming a clip… (~1-3 min)` : `📸 ${botName} is taking a photo…`}
          </span>
        </div>
      )}
      {photo.locked && loaded && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/20 p-4 text-center">
          <span className="text-2xl">🔒</span>
          <button onClick={unlock} disabled={unlocking} className="btn-primary rounded-full px-4 py-2 text-xs">
            {unlocking ? "Unlocking…" : `Unlock for 💎 ${unlockCost ?? "?"}`}
          </button>
          {unlockError && (
            <span className="rounded bg-black/60 px-2 py-1 text-[11px] text-amber-200">
              {unlockError.startsWith("Sign in") ? <a href="/account" className="underline">{unlockError}</a> : unlockError}
            </span>
          )}
        </div>
      )}
      {!photo.locked && loaded && (
        <span className="absolute right-1.5 top-1.5 rounded bg-black/50 px-1.5 py-0.5 text-[9px] text-white/70" title="AI-generated">
          AI{isVideoKind && !playable ? " · mock clip" : ""}
        </span>
      )}
    </div>
  );
}

const NOTICES: Record<string, (p: { balance?: number; cost?: number }) => string> = {
  insufficient_credits: ({ cost, balance }) => `Not enough credits for a photo (${cost ?? "?"} needed, you have ${balance ?? 0}).`,
  rate_limited: () => "Photo limit reached — try again in a few minutes.",
  daily_limit: () => "You've reached today's free photo limit. Come back tomorrow!",
  not_allowed: () => "That photo request isn't allowed.",
  no_photo_to_edit: () => "There's no photo to edit yet — ask for one first.",
  no_photo_to_animate: () => "Videos animate a photo — ask for a photo first, then ask for a clip of it.",
  locked_source: () => "Unlock the last photo before asking for changes to it.",
};

/** Shown when the tool reports a non-ok result the user should act on. */
export function PhotoNotice({ reason, balance, cost }: { reason: string; balance?: number; cost?: number }) {
  const text = NOTICES[reason]?.({ balance, cost });
  if (!text) return null;
  return <div className="w-60 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">💎 {text}</div>;
}
