import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SnowBots — Launch AI personas in minutes",
  description:
    "Build, brand and monetize AI characters with long-term memory, gamification, custom domains and built-in safety.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
