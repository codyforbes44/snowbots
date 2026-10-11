import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { getBotById } from "@/lib/services/bots";
import { listSheets, type SheetView } from "@/lib/media/character-sheet";
import { chainFor, isMediaMockMode } from "@/lib/media/router";
import { getPhotoStats, pricingFor } from "@/lib/media/chat-photo";
import { LORA_EST_COST_USD, LORA_MIN_IMAGES } from "@/lib/media/lora";
import { c2paEnabled } from "@/lib/media/c2pa";
import {
  activateSheetAction,
  checkLoraAction,
  chooseAnchorAction,
  disableLoraAction,
  regenerateAction,
  savePhotoPricingAction,
  setAvatarAction,
  startSheetAction,
  toggleApprovalAction,
  trainLoraAction,
} from "./actions";

export const dynamic = "force-dynamic";

const STATUS_COPY: Record<string, string> = {
  anchoring: "Generating face candidates",
  awaiting_anchor: "Pick the face",
  expanding: "Generating angles & expressions",
  ready: "Review & activate",
  failed: "Failed",
};

export default async function LookPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bot = await getBotById(id);
  if (!bot) notFound();

  const sheets = await listSheets(id);
  const current = sheets[0];
  const busy =
    sheets.some((s) => s.assets.some((a) => a.status === "queued" || a.status === "running")) ||
    sheets.some((s) => s.loraStatus === "training");
  const chain = bot.contentTier === "standard" ? chainFor("sheet", "standard") : [];
  const activeSheet = sheets.find((s) => s.active);
  const hasLora = activeSheet?.loraStatus === "ready";
  const photoChain = bot.contentTier === "standard" ? chainFor(bot.version.modelPolicy.tier === "premium" ? "chat_premium" : "chat_standard", "standard", { lora: hasLora }) : [];
  const pricing = pricingFor(bot);
  const stats = await getPhotoStats(id);

  return (
    <div className="space-y-8">
      <AutoRefresh active={busy} />
      <div className="flex flex-wrap items-center gap-4">
        <Link href={`/dashboard/bots/${id}`} className="text-sm text-muted hover:text-foreground">
          ← {bot.name}
        </Link>
        <h1 className="flex-1 text-2xl font-semibold">Look & images</h1>
        <span className="rounded-full border border-border px-3 py-1 text-xs text-muted">
          {isMediaMockMode() ? "Dev mock (add BFL_API_KEY / FAL_KEY)" : `Sheet route: ${chain.map((c) => `${c.provider}:${c.model}`).join(" → ")}`}
        </span>
      </div>

      <section className="card p-6">
        <h2 className="font-semibold">{current ? "New character sheet version" : "Create the character sheet"}</h2>
        <p className="mt-1 text-sm text-muted">
          The Art Director writes a permanent identity description, FLUX.2 generates face candidates, you pick one, and
          every angle and expression is generated from that face for consistent images everywhere.
        </p>
        <ActionForm action={startSheetAction.bind(null, id)} submitLabel="✨ Generate face candidates" pendingLabel="Designing…" className="mt-4">
          <label className="label" htmlFor="look">
            Look notes (optional)
          </label>
          <textarea
            id="look"
            name="look"
            rows={2}
            maxLength={600}
            className="input"
            placeholder="e.g. late 20s, freckles, copper-red curly hair, green eyes, athletic snowboarder build"
          />
          <p className="mt-2 text-xs text-muted">Characters must be original and clearly adult (25+). Real-person likenesses are not allowed.</p>
        </ActionForm>
      </section>

      <section className="card p-6">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="flex-1 font-semibold">In-chat photos</h2>
          <span className="text-xs text-muted">
            {stats.last30Days} photos · {stats.edits} edits · {stats.unlocked}/{stats.locked} unlocked (30 days)
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Route: {photoChain.map((c) => `${c.provider}:${c.model}`).join(" → ") || "—"} · Provenance: IPTC AI label
          {c2paEnabled() ? " + C2PA Content Credentials" : " (add C2PA_CERT_PEM/C2PA_KEY_PEM for Content Credentials)"}
        </p>
        <p className="mt-1 text-xs text-muted">
          Quality check:{" "}
          {stats.qaAvg != null
            ? `avg ${stats.qaAvg}/10 across ${stats.qaGraded} graded · ${stats.qaRetried} auto-regenerated · ${stats.qaFailed} shipped below threshold`
            : "every photo is graded by a vision model (hands, eyes, stray text, prompt match) and regenerated if it scores low. No graded photos yet."}
        </p>
        <p className="mt-1 text-xs text-muted">
          Face match:{" "}
          {stats.faceAvg != null
            ? `avg ${stats.faceAvg}/10 vs the anchor across ${stats.faceChecked} photos · ${stats.faceFailed} flagged as drifted`
            : "each photo is compared to the approved anchor portrait; drifted faces are regenerated."}
          {stats.bestOf ? ` · ${stats.bestOf} picked best-of-N` : ""}
        </p>
        <ActionForm action={savePhotoPricingAction.bind(null, id)} submitLabel="Save pricing" className="mt-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="mode">
                Pricing model
              </label>
              <select id="mode" name="mode" defaultValue={pricing.mode} className="input">
                <option value="pay_per_photo">Pay per photo (credits on request)</option>
                <option value="blur_unlock">Blurred preview → pay to unlock</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="unlockCost">
                Unlock price (credits)
              </label>
              <input id="unlockCost" name="unlockCost" type="number" min={1} max={1000} defaultValue={pricing.unlockCost} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="freePerDay">
                Free locked photos / user / day
              </label>
              <input id="freePerDay" name="freePerDay" type="number" min={0} max={100} defaultValue={pricing.freePerDay} className="input" />
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">
            Blur-unlock is the highest-converting paywall for companion apps: the photo is generated, the user sees a
            blurred preview, and pays to reveal it. The daily cap bounds your generation spend.
          </p>
        </ActionForm>
      </section>

      {sheets.map((sheet, i) => (
        <SheetSection
          key={sheet.id}
          botId={id}
          sheet={sheet}
          defaultOpen={i === 0}
          avatarUrl={bot.avatarUrl}
          monthlyPhotos={stats.last30Days}
        />
      ))}
    </div>
  );
}

function SheetSection({
  botId,
  sheet,
  defaultOpen,
  avatarUrl,
  monthlyPhotos,
}: {
  botId: string;
  sheet: SheetView;
  defaultOpen: boolean;
  avatarUrl: string | null;
  monthlyPhotos: number;
}) {
  const candidates = sheet.assets.filter((a) => a.kind === "anchor_candidate");
  const refs = sheet.assets
    .filter((a) => a.kind === "sheet_ref")
    .sort((a, b) => (a.id === sheet.anchorAssetId ? -1 : b.id === sheet.anchorAssetId ? 1 : 0));
  const approvedCount = refs.filter((r) => r.approved).length;

  return (
    <details open={defaultOpen} className="card p-6">
      <summary className="flex cursor-pointer list-none items-center gap-3">
        <span className="font-semibold">Sheet v{sheet.version}</span>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">{STATUS_COPY[sheet.status] ?? sheet.status}</span>
        {sheet.active && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">Active</span>}
        <span className="flex-1" />
        {refs.length > 0 && <span className="text-xs text-muted">{approvedCount} approved refs</span>}
      </summary>

      <p className="mt-4 rounded-lg bg-background/50 p-3 text-xs leading-relaxed text-muted">
        <span className="font-medium text-foreground">Identity block:</span> {sheet.identityBlock}
      </p>

      {(sheet.status === "anchoring" || sheet.status === "awaiting_anchor" || (sheet.status === "failed" && !refs.length)) && (
        <>
          <h3 className="mt-6 text-sm font-medium">Choose the face</h3>
          <div className="mt-3 grid grid-cols-2 gap-4 md:grid-cols-4">
            {candidates.map((a) => (
              <Tile key={a.id} asset={a}>
                {a.status === "succeeded" && (
                  <form action={chooseAnchorAction.bind(null, botId, sheet.id, a.id)}>
                    <button className="btn-primary w-full py-1.5 text-xs">Use this face</button>
                  </form>
                )}
                <form action={regenerateAction.bind(null, botId, a.id)}>
                  <button className="btn-ghost w-full py-1.5 text-xs" disabled={a.status === "queued" || a.status === "running"}>
                    Re-roll
                  </button>
                </form>
              </Tile>
            ))}
          </div>
        </>
      )}

      {refs.length > 0 && (
        <>
          <h3 className="mt-6 text-sm font-medium">Reference set</h3>
          <p className="text-xs text-muted">
            Un-approve any image where the face drifted. Approved refs feed FLUX.2 multi-reference (and LoRA training later).
          </p>
          <div className="mt-3 grid grid-cols-2 gap-4 md:grid-cols-4">
            {refs.map((a) => (
              <Tile key={a.id} asset={a} highlight={a.id === sheet.anchorAssetId} isAvatar={!!a.url && a.url === avatarUrl}>
                {a.status === "succeeded" && (
                  <div className="flex gap-1">
                    <form action={toggleApprovalAction.bind(null, botId, a.id, !a.approved)} className="flex-1">
                      <button className={`w-full py-1.5 text-xs ${a.approved ? "btn-primary" : "btn-ghost"}`}>
                        {a.approved ? "✓ Approved" : "Approve"}
                      </button>
                    </form>
                    <form action={setAvatarAction.bind(null, botId, a.id)}>
                      <button className="btn-ghost px-2 py-1.5 text-xs" title="Use as avatar">
                        👤
                      </button>
                    </form>
                  </div>
                )}
                {a.id !== sheet.anchorAssetId && (
                  <form action={regenerateAction.bind(null, botId, a.id)}>
                    <button className="btn-ghost w-full py-1.5 text-xs" disabled={a.status === "queued" || a.status === "running"}>
                      Re-roll
                    </button>
                  </form>
                )}
              </Tile>
            ))}
          </div>
        </>
      )}

      {sheet.active && sheet.status === "ready" && (
        <LoraPanel botId={botId} sheet={sheet} approvedCount={approvedCount} monthlyPhotos={monthlyPhotos} />
      )}

      {sheet.status === "ready" && !sheet.active && (
        <ActionForm action={activateSheetAction.bind(null, botId, sheet.id)} submitLabel="Activate sheet & set avatar" className="mt-6">
          <p className="text-xs text-muted">Activating makes this sheet the identity source for all future images.</p>
        </ActionForm>
      )}
    </details>
  );
}

function LoraPanel({ botId, sheet, approvedCount, monthlyPhotos }: { botId: string; sheet: SheetView; approvedCount: number; monthlyPhotos: number }) {
  const status = sheet.loraStatus;
  return (
    <div className="mt-6 rounded-xl border border-border bg-background/40 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex-1 text-sm font-medium">Identity LoRA</h3>
        <span
          className={`rounded-full px-2 py-0.5 text-xs ${
            status === "ready" ? "bg-emerald-500/15 text-emerald-300" : status === "training" ? "bg-amber-500/15 text-amber-300" : "bg-white/10"
          }`}
        >
          {status === "none" ? "Not trained" : status}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Fine-tunes FLUX.2 [dev] on this sheet so standard photos come from your own model: cheaper, faster and even more
        consistent. Recommended above ~500 photos/month (you&apos;re at {monthlyPhotos}). Needs {LORA_MIN_IMAGES()}+ approved refs
        (have {approvedCount}). Est. ${LORA_EST_COST_USD()} per training run on fal.
      </p>
      {status === "ready" && (
        <p className="mt-2 text-xs">
          Trigger <code className="rounded bg-white/10 px-1">{sheet.loraTrigger}</code> · trained{" "}
          {sheet.loraTrainedAt ? new Date(sheet.loraTrainedAt).toLocaleString() : ""}
        </p>
      )}
      {status === "failed" && sheet.loraError && <p className="mt-2 text-xs text-red-400">{sheet.loraError}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {status !== "training" && (
          <ActionForm
            action={trainLoraAction.bind(null, botId, sheet.id)}
            submitLabel={status === "ready" ? "Retrain LoRA" : "Train identity LoRA"}
            pendingLabel="Packaging dataset…"
          >
            <span />
          </ActionForm>
        )}
        {status === "training" && (
          <form action={checkLoraAction.bind(null, botId, sheet.id)}>
            <button className="btn-ghost px-3 py-1.5 text-xs">Check status</button>
          </form>
        )}
        {status === "ready" && (
          <form action={disableLoraAction.bind(null, botId, sheet.id)} className="self-end">
            <button className="btn-ghost px-3 py-1.5 text-xs">Disable LoRA</button>
          </form>
        )}
      </div>
    </div>
  );
}

type TileAsset = SheetView["assets"][number];

function Tile({
  asset,
  children,
  highlight,
  isAvatar,
}: {
  asset: TileAsset;
  children?: React.ReactNode;
  highlight?: boolean;
  isAvatar?: boolean;
}) {
  const pending = asset.status === "queued" || asset.status === "running";
  return (
    <div className={`overflow-hidden rounded-xl border ${highlight ? "border-accent" : "border-border"} bg-background/40`}>
      <div className="relative aspect-[4/5] bg-black/30">
        {asset.url && asset.status === "succeeded" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.url} alt={asset.label ?? "generated image"} className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="grid h-full place-items-center p-3 text-center text-xs text-muted">
            {pending ? <span className="animate-pulse">Generating…</span> : asset.status === "blocked" ? "Blocked by safety filter" : asset.error ?? "Failed"}
          </div>
        )}
        <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px]">
          {asset.label?.replace(/_/g, " ")}
          {highlight ? " · anchor" : ""}
          {isAvatar ? " · avatar" : ""}
        </span>
        {asset.model && asset.status === "succeeded" && (
          <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[9px] text-muted">{asset.model}</span>
        )}
      </div>
      <div className="space-y-1 p-2">{children}</div>
    </div>
  );
}
