export const metadata = { title: "Check your email" };

export default function Page() {
  return (
    <>
      <h1 className="text-xl font-semibold">Check your email 📬</h1>
      <p className="mt-3 text-sm text-muted">
        If that address can receive email, we just sent a sign-in link. It works once and expires in 15 minutes. Open it in this browser
        to keep your chats and credits.
      </p>
      <p className="mt-4 text-xs text-muted">Nothing there? Check spam, or go back and request a new link.</p>
    </>
  );
}
