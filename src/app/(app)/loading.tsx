import { Skeleton, SkeletonList } from "@/components/ui/Loading";

/** Shown at once when someone changes page, until the server answers. */
export default function Loading() {
  return (
    // Waits a moment, so that a quick page does not flash
    <div
      className="rise h-full px-4 sm:px-6 py-6 space-y-6"
      style={{ "--i": 4 } as React.CSSProperties}
    >
      <Skeleton className="h-8 w-48" />
      <SkeletonList rows={6} />
    </div>
  );
}
