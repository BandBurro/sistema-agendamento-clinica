"use client";

import { useDroppable } from "@dnd-kit/core";
import { StatusIcon } from "@/components/ui/StatusBadge";
import { STATUS_STYLES } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";
import type { AppointmentWithRelations } from "@/types";

interface Props {
  status: AppointmentStatus;
  label: string;
  appointments: AppointmentWithRelations[];
  onCardClick: (appt: AppointmentWithRelations) => void;
  children: React.ReactNode;
}

export function KanbanColumn({ status, label, appointments, children }: Props) {
  const { setNodeRef, isOver } = useDroppable({ id: status });

  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col w-64 shrink-0 rounded-2xl border transition-all duration-200 ${
        isOver
          ? "border-indigo-200 bg-indigo-50 shadow-sm"
          : "border-gray-200 bg-white shadow-sm"
      }`}
    >
      {/* Status top stripe */}
      <div className={`h-1 rounded-t-2xl ${STATUS_STYLES[status].solid}`} />

      {/* Column header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
        <p className="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
          <StatusIcon status={status} />
          {label}
        </p>
        <span key={appointments.length} className={`rise text-xs font-semibold px-2 py-0.5 rounded-full ${STATUS_STYLES[status].soft}`}>
          {appointments.length}
        </span>
      </div>

      {/* Cards */}
      <div className="flex flex-col gap-2 p-3 min-h-[120px]">{children}</div>
    </div>
  );
}
