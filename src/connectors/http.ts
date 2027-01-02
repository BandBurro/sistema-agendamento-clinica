/**
 * The scheduling contract over HTTP: which method lives at which address. Our
 * client (rest.ts) and our server (app/api/v1) both read this table.
 */
import type { SchedulingErrorCode, SchedulingPort } from "@/modules/assistant/contract";

export const HTTP_ROUTES: Record<keyof SchedulingPort, `${"GET" | "POST"} /${string}`> = {
  describe: "GET /scheduling",
  findPatientsByPhone: "POST /patients/lookup",
  registerPatient: "POST /patients",
  listProfessionals: "GET /professionals",
  findSlots: "GET /slots",
  book: "POST /appointments",
  listAppointments: "GET /appointments",
  reschedule: "POST /appointments/{id}/reschedule",
  cancel: "POST /appointments/{id}/cancel",
  confirmAttendance: "POST /appointments/{id}/confirm",
  askEarlierTime: "POST /appointments/{id}/earlier-time",
};

export const HTTP_STATUS: Record<SchedulingErrorCode, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  INVALID: 422,
  CONFLICT: 409,
  UNSUPPORTED: 501,
  UNAVAILABLE: 503,
};
