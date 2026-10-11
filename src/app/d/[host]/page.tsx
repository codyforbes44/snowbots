import type { Metadata } from "next";
import { BotChatPage } from "@/components/bot-chat-page";
import { getBotByHostname } from "@/lib/services/bots";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ host: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const bot = await getBotByHostname(decodeURIComponent((await params).host));
  return bot ? { title: `${bot.name} — ${bot.tagline}`, description: bot.tagline } : {};
}

/** Custom-domain entry point (middleware rewrites chat.brand.com -> /d/chat.brand.com). */
export default async function Page({ params }: Params) {
  return <BotChatPage bot={await getBotByHostname(decodeURIComponent((await params).host))} returnPath="/" />;
}
