import type { Metadata } from "next";
import { BotChatPage } from "@/components/bot-chat-page";
import { getBotBySlug } from "@/lib/services/bots";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const bot = await getBotBySlug((await params).slug);
  return bot ? { title: `${bot.name} — ${bot.tagline}`, description: bot.tagline } : {};
}

export default async function Page({ params }: Params) {
  const { slug } = await params;
  return <BotChatPage bot={await getBotBySlug(slug)} returnPath={`/b/${encodeURIComponent(slug)}`} />;
}
