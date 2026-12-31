/** Where something is about to appear. */
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`animate-pulse bg-gray-200/70 rounded-lg ${className}`} />
  );
}

/** The shape of a list while it loads. */
export function SkeletonList({
  rows = 4,
  className = "h-14",
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">Carregando...</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={className} />
      ))}
    </div>
  );
}

/** A thin line along the top of something that is being refreshed. */
export function LoadingBar({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <div role="status" className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
      <span className="sr-only">Carregando...</span>
      <div className="loading-bar h-full w-1/3 bg-indigo-500" />
    </div>
  );
}
