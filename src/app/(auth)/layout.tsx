import Link from "next/link";
import { LegalFooter } from "@/components/legal-footer";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="snow-bg grid min-h-screen place-items-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-6 block text-center text-lg font-semibold tracking-tight">
          ❄️ SnowBots
        </Link>
        <div className="card p-6">{children}</div>
        <div className="mt-6">
          <LegalFooter compact />
        </div>
      </div>
    </div>
  );
}
