/** The clinic's tooth mark, drawn in the current text color. */
export function BrandMark({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 6.2C10 4.200 5 3.800 5 9c0 4 1.600 4.500 2.200 8.200.4 2.600 2.400 2.600 2.800.2.300-1.900.7-3.200 2-3.200s1.700 1.300 2 3.200c.4 2.400 2.400 2.400 2.800-.2C17.400 13.500 19 13 19 9c0-5.200-5-4.800-7-2.800Z" />
    </svg>
  );
}

/** Mark and name, side by side. */
export function Brand() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="w-8 h-8 bg-indigo-600 text-white rounded-lg flex items-center justify-center shrink-0">
        <BrandMark />
      </span>
      <span className="font-semibold text-gray-900 text-sm">Clínica Dental</span>
    </span>
  );
}
