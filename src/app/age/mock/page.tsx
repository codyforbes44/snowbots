import { notFound } from "next/navigation";
import { ageProvider } from "@/lib/safety/age";

export const dynamic = "force-dynamic";

/** Stand-in for a real vendor's hosted flow (development only). */
export default async function MockAgePage({ searchParams }: { searchParams: Promise<{ check?: string }> }) {
  if (ageProvider()?.id !== "mock") notFound();
  const { check } = await searchParams;
  return (
    <main className="mx-auto max-w-md p-8">
      <div className="card p-6">
        <p className="text-xs uppercase tracking-wide text-muted">Development simulator</p>
        <h1 className="mt-1 text-xl font-semibold">Age verification</h1>
        <p className="mt-2 text-sm text-muted">
          In production this step is handled by the age-assurance vendor (face age estimation or ID check). Nothing here is stored except the
          outcome.
        </p>
        <form action="/api/age/mock" method="post" className="mt-6 flex gap-3">
          <input type="hidden" name="check" value={check ?? ""} />
          <button className="btn-primary flex-1" name="outcome" value="verified">Simulate: verified adult</button>
          <button className="btn-ghost flex-1" name="outcome" value="failed">Simulate: failed</button>
        </form>
      </div>
    </main>
  );
}
