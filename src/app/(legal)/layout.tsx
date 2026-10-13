import Link from "next/link";
import { LegalFooter } from "@/components/legal-footer";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="snow-bg min-h-screen">
      <header className="mx-auto flex max-w-3xl items-center px-6 py-5">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          ❄️ SnowBots
        </Link>
      </header>
      <main id="content" className="mx-auto max-w-3xl px-6 pb-16">
        <article className="card p-6 sm:p-10 text-sm leading-relaxed [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:font-semibold [&_li]:mt-1 [&_ul]:list-disc [&_ul]:pl-5 [&_p]:mt-3 [&_a]:underline [&_table]:mt-3 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:p-2 [&_td]:align-top [&_th]:border [&_th]:border-border [&_th]:p-2 [&_th]:text-left">
          {children}
        </article>
      </main>
      <LegalFooter />
    </div>
  );
}
