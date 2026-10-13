import { LegalFooter } from "@/components/legal-footer";

/** Fan account pages. Served on the app host and on creator custom domains (see middleware FAN_PATHS). */
export default function FanLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="snow-bg grid min-h-screen place-items-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="card p-6">{children}</div>
        <div className="mt-6">
          <LegalFooter compact />
        </div>
      </div>
    </div>
  );
}
