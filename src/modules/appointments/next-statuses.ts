import type { AppointmentStatus } from "@/generated/prisma/client";
import { clinicNow, dateFromDb, timeFromDb } from "@/lib/clinic-time";
import { VALID_TRANSITIONS, type AppointmentWithRelations } from "@/types";

/** Where staff can move an appointment now. It is no no-show before it starts, or once they came. */
export function nextStatuses(
  a: Pick<AppointmentWithRelations, "status" | "date" | "startTime" | "arrivedAt">
): AppointmentStatus[] {
  const now = clinicNow(new Date());
  const start = `${dateFromDb(new Date(a.date))} ${timeFromDb(new Date(a.startTime))}`;
  const missed = start <= `${now.date} ${now.time}` && !a.arrivedAt;
  return VALID_TRANSITIONS[a.status].filter((s) => s !== "NO_SHOW" || missed);
}
