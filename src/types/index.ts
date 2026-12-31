import type { Role, AppointmentStatus } from "@/generated/prisma/client";

export type { Role, AppointmentStatus };

export interface WorkingHour {
  day: "MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY";
  start: string; // "HH:mm"
  end: string; // "HH:mm"
}

export interface AppointmentWithRelations {
  id: string;
  patientId: string;
  dentistId: string;
  date: Date;
  startTime: Date;
  endTime: Date;
  status: AppointmentStatus;
  notes: string | null;
  attendanceConfirmedAt?: Date | string | null;
  arrivedAt?: Date | string | null;
  calledAt?: Date | string | null;
  createdAt: Date;
  updatedAt: Date;
  patient: {
    id: string;
    phone: string;
    user: { id: string; name: string; email: string | null };
  };
  dentist: {
    id: string;
    specialty: string;
    room?: string | null;
    user: { id: string; name: string; email: string | null };
  };
  service?: { id: string; name: string } | null;
  /** Set while the patient waits for an earlier time. */
  waitlistEntry?: { id: string } | null;
}

export interface DentistWithUser {
  id: string;
  specialty: string;
  workingHours: WorkingHour[];
  user: { id: string; name: string; email: string | null };
}

export interface PatientWithUser {
  id: string;
  phone: string;
  dateOfBirth: Date;
  medicalNotes: string | null;
  user: { id: string; name: string; email: string | null };
}

/** The one place that says how a status looks. The colors are in app/globals.css. */
export const STATUS_STYLES: Record<
  AppointmentStatus,
  { soft: string; solid: string; edge: string; color: string }
> = {
  REQUESTED: {
    soft: "bg-requested-tint text-requested-ink border-requested/50 border-dashed",
    solid: "bg-requested",
    edge: "border-l-requested",
    color: "var(--color-requested)",
  },
  SCHEDULED: {
    soft: "bg-scheduled-tint text-scheduled-ink border-scheduled/30",
    solid: "bg-scheduled",
    edge: "border-l-scheduled",
    color: "var(--color-scheduled)",
  },
  IN_PROGRESS: {
    soft: "bg-in-progress-tint text-in-progress-ink border-in-progress/30",
    solid: "bg-in-progress",
    edge: "border-l-in-progress",
    color: "var(--color-in-progress)",
  },
  COMPLETED: {
    soft: "bg-completed-tint text-completed-ink border-completed/30",
    solid: "bg-completed",
    edge: "border-l-completed",
    color: "var(--color-completed)",
  },
  CANCELLED: {
    soft: "bg-cancelled-tint text-cancelled-ink border-cancelled/30",
    solid: "bg-cancelled",
    edge: "border-l-cancelled",
    color: "var(--color-cancelled)",
  },
  NO_SHOW: {
    soft: "bg-no-show-tint text-no-show-ink border-no-show/30",
    solid: "bg-no-show",
    edge: "border-l-no-show",
    color: "var(--color-no-show)",
  },
};

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  REQUESTED: "Solicitado",
  SCHEDULED: "Agendado",
  IN_PROGRESS: "Em Atendimento",
  COMPLETED: "Concluído",
  CANCELLED: "Cancelado",
  NO_SHOW: "Não compareceu",
};

export const VALID_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  REQUESTED: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["REQUESTED", "IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  IN_PROGRESS: ["SCHEDULED", "COMPLETED", "CANCELLED"],
  COMPLETED: ["IN_PROGRESS"],
  CANCELLED: ["REQUESTED"],
  NO_SHOW: ["SCHEDULED"],
};

/** An appointment in one of these no longer holds its time. */
export const FREES_TIME: AppointmentStatus[] = ["CANCELLED", "NO_SHOW"];
