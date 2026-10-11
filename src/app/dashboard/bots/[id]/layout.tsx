import { requireBotPage } from "@/lib/auth/session";

/** Every /dashboard/bots/[id]/** page: only the owner (or an admin) gets in. */
export default async function BotLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireBotPage(id);
  return <>{children}</>;
}
