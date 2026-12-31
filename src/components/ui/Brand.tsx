import { HeartPulse } from "lucide-react";
import { CLINIC_NAME } from "@/lib/clinic";

/** The product's mark, drawn in the current text color. */
export function BrandMark({ className = "w-5 h-5" }: { className?: string }) {
  return <HeartPulse className={className} strokeWidth={1.75} aria-hidden="true" />;
}

/** Mark and name, side by side. */
export function Brand() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="w-8 h-8 bg-indigo-600 text-white rounded-lg flex items-center justify-center shrink-0">
        <BrandMark />
      </span>
      <span className="font-semibold text-gray-900 text-sm">{CLINIC_NAME}</span>
    </span>
  );
}
