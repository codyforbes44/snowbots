import { ActionForm } from "@/components/action-form";
import { createBotFromIdea, createBotFromUrl } from "../actions";
import { isMockMode } from "@/lib/ai/router";
import { firecrawlEnabled } from "@/lib/knowledge/firecrawl";

export const dynamic = "force-dynamic";

const EXAMPLES = [
  "A sarcastic but caring snowboard coach named Jax who lives in Whistler",
  "A cozy cabin storyteller named Elsa who tells interactive winter mysteries",
  "A motivating fitness buddy named Rio who loves trail running",
];

export default function NewBotPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-semibold">Persona Studio</h1>
      <p className="mt-1 text-sm text-muted">
        Describe your character in one sentence. SnowBots drafts the personality, backstory, voice, greeting and
        branding. You can edit everything after.
      </p>

      <ActionForm action={createBotFromIdea} submitLabel="✨ Generate persona" pendingLabel="Generating…" className="card mt-6 p-6">
        <label className="label" htmlFor="idea">
          Your idea
        </label>
        <textarea id="idea" name="idea" rows={3} className="input" placeholder={EXAMPLES[0]} required minLength={8} maxLength={400} />
        <div className="mt-3 space-y-1 text-xs text-muted">
          <p>Try:</p>
          {EXAMPLES.map((e) => (
            <p key={e}>• {e}</p>
          ))}
        </div>
        {isMockMode() && (
          <p className="mt-3 text-xs text-amber-300">
            Dev mock mode: a template persona will be created. Add OPENROUTER_API_KEY for AI-generated personas.
          </p>
        )}
      </ActionForm>

      <ActionForm action={createBotFromUrl} submitLabel="🌐 Build from website" pendingLabel="Reading site & drafting…" className="card mt-6 p-6">
        <h2 className="font-semibold">…or build a brand / creator bot from your website</h2>
        <p className="mt-1 text-xs text-muted">
          Paste your site or link-in-bio. SnowBots reads it ({firecrawlEnabled() ? "via Firecrawl" : "basic mode; add FIRECRAWL_API_KEY for JS-heavy sites"}),
          drafts a persona grounded in your content, and saves the text as the bot&apos;s knowledge base. Only text is imported.
        </p>
        <label className="label mt-4" htmlFor="url">
          Website URL
        </label>
        <input id="url" name="url" type="url" required className="input" placeholder="https://yourbrand.com" />
        <label className="label mt-3" htmlFor="notes">
          Notes (optional)
        </label>
        <input id="notes" name="notes" maxLength={300} className="input" placeholder="e.g. playful tone, focus on our winter gear line" />
        <label className="mt-3 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" name="consent" required /> I own this website or have the right to use its content
        </label>
      </ActionForm>
    </div>
  );
}
