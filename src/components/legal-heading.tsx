import { LEGAL } from "@/lib/legal";

export function LegalHeading({ title }: { title: string }) {
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
      <p className="mt-2 text-xs text-muted">Effective date: {LEGAL.effectiveDate}</p>
    </>
  );
}
