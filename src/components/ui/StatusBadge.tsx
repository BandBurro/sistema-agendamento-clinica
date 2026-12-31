import { Ban, CalendarCheck, CircleCheck, Hourglass, Stethoscope, UserX } from "lucide-react";
import { STATUS_LABELS, STATUS_STYLES } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";

const STATUS_ICONS = {
  REQUESTED: Hourglass,
  SCHEDULED: CalendarCheck,
  IN_PROGRESS: Stethoscope,
  COMPLETED: CircleCheck,
  CANCELLED: Ban,
  NO_SHOW: UserX,
} satisfies Record<AppointmentStatus, unknown>;

/** A status is never told by color alone: every view shows its icon or its name. */
export function StatusIcon({ status, className = "" }: Props) {
  const Icon = STATUS_ICONS[status];
  return <Icon aria-hidden="true" className={`w-3.5 h-3.5 shrink-0 ${className}`} />;
}

interface Props {
  status: AppointmentStatus;
  className?: string;
}

export function StatusBadge({ status, className = "" }: Props) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium border whitespace-nowrap ${STATUS_STYLES[status].soft} ${className}`}
    >
      <StatusIcon status={status} />
      {STATUS_LABELS[status]}
    </span>
  );
}
