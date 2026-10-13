export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

/**
 * Landing page for the emailed link. Signing in needs a click (POST) so email security scanners
 * that prefetch links can't use up the one-time token.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className="text-xl font-semibold">Finish signing in</h1>
      {token ? (
        <form action="/api/fan/verify" method="post" className="mt-6">
          <input type="hidden" name="token" value={token} />
          <button className="btn-primary w-full">Sign in</button>
        </form>
      ) : (
        <p className="mt-3 text-sm text-muted">This sign-in link is incomplete. Request a new one from the chat.</p>
      )}
    </>
  );
}
