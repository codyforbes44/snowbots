import Link from "next/link";
import { LEGAL_LINKS } from "@/lib/legal";

/** Shared footer with every legal link. `compact` is for the chat screen. */
export function LegalFooter({ compact = false, note }: { compact?: boolean; note?: string }) {
  return (
    <footer className={compact ? "mt-1 text-center text-[10px] text-muted" : "border-t border-border py-8 text-center text-xs text-muted"}>
      {note && <p className={compact ? "" : "mb-3"}>{note}</p>}
      <nav aria-label="Legal">
        <ul className={`flex flex-wrap justify-center ${compact ? "gap-x-2 gap-y-0.5" : "gap-x-4 gap-y-2"}`}>
          {LEGAL_LINKS.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className="underline-offset-2 hover:text-foreground hover:underline">
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  );
}
