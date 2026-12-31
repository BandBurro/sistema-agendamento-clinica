import type { SchedulingPort } from "@/modules/assistant/contract";
import { createInternalConnector } from "./internal";

/** The scheduling system this deployment talks to. */
export function schedulingPort(): SchedulingPort {
  const slotMinutes = Number(process.env.ASSISTANT_SLOT_MINUTES || 60);
  if (!Number.isInteger(slotMinutes) || slotMinutes < 5 || slotMinutes > 480) {
    throw new Error("ASSISTANT_SLOT_MINUTES must be a whole number from 5 to 480");
  }
  return createInternalConnector({
    clinicName: process.env.ASSISTANT_CLINIC_NAME || "Clínica Dental",
    slotMinutes,
    booking: process.env.ASSISTANT_BOOKING === "pending" ? "pending" : "confirmed",
    minNoticeMinutes: 60,
    maxUpcoming: 3,
    closedDates: (process.env.ASSISTANT_CLOSED_DATES ?? "").split(",").map((d) => d.trim()),
  });
}
