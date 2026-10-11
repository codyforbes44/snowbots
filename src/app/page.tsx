import Link from "next/link";

const FEATURES = [
  ["✨", "AI Persona Studio", "Describe a character in one line. Get a complete personality, backstory, voice and branding — then fine-tune with versioning and rollback."],
  ["🧠", "Real long-term memory", "Bots remember names, preferences and stories across weeks, so every chat feels personal."],
  ["🎮", "Built-in gamification", "XP, levels, daily streaks and relationship progress drive retention without any setup."],
  ["🔀", "Smart model routing", "Fast, balanced or premium tiers with automatic fallback across providers. Swap models without rewiring."],
  ["🌐", "Your brand, your domain", "Custom domains, colors and avatars. Web today; Telegram, Discord and embeddable widget next."],
  ["🛡️", "Safety by default", "Non-negotiable platform rules, moderation on every message, AI disclosure and crisis handling."],
  ["📈", "Creator analytics", "Users, engagement, retention and blocked content per bot, with funnels and A/B testing on the roadmap."],
  ["💸", "Monetization engine", "Subscriptions, credits, pay-per-media and tips — with payment routing handled for you. (Coming in Phase 1.)"],
];

export default function Home() {
  return (
    <div className="snow-bg min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-5">
        <span className="text-lg font-semibold tracking-tight">❄️ SnowBots</span>
        <nav className="hidden gap-5 text-sm text-muted sm:flex">
          <a href="#features" className="hover:text-foreground">Features</a>
          <a href="#how" className="hover:text-foreground">How it works</a>
        </nav>
        <div className="flex-1" />
        <Link href="/dashboard" className="btn-ghost py-1.5">Dashboard</Link>
      </header>

      <section className="mx-auto max-w-4xl px-6 pb-20 pt-16 text-center">
        <p className="mx-auto inline-block rounded-full border border-border bg-card/60 px-3 py-1 text-xs text-muted">
          The creator platform for AI personas
        </p>
        <h1 className="mt-6 text-4xl font-bold tracking-tight sm:text-6xl">
          Launch AI characters people{" "}
          <span className="bg-gradient-to-r from-sky-300 to-violet-300 bg-clip-text text-transparent">love talking to</span>.
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg text-muted">
          Build in 5 minutes. Memory, gamification, custom domains and safety included. Earn on every channel.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/dashboard/new" className="btn-primary px-6 py-3 text-base">Create your persona</Link>
          <Link href="/b/aurora" className="btn-ghost px-6 py-3 text-base">Chat with a demo ↗</Link>
        </div>
      </section>

      <section id="features" className="mx-auto max-w-6xl px-6 pb-24">
        <h2 className="text-center text-3xl font-semibold">Everything you need to launch an AI persona</h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(([icon, title, body]) => (
            <div key={title} className="card p-5">
              <div className="text-2xl">{icon}</div>
              <h3 className="mt-3 font-semibold">{title}</h3>
              <p className="mt-2 text-sm text-muted">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="how" className="mx-auto max-w-5xl px-6 pb-24">
        <h2 className="text-center text-3xl font-semibold">From idea to live in three steps</h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-3">
          {[
            ["1", "Describe", "One sentence in Persona Studio generates your character."],
            ["2", "Brand", "Pick colors, avatar, model tier and your own domain."],
            ["3", "Launch & learn", "Share the link, watch analytics, iterate with versioning."],
          ].map(([n, t, b]) => (
            <div key={n} className="card p-6">
              <div className="grid h-8 w-8 place-items-center rounded-full bg-accent font-bold text-slate-950">{n}</div>
              <h3 className="mt-4 font-semibold">{t}</h3>
              <p className="mt-2 text-sm text-muted">{b}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="border-t border-border py-8 text-center text-xs text-muted">
        © {new Date().getFullYear()} SnowBots · AI characters are clearly disclosed as AI.
      </footer>
    </div>
  );
}
