import { CLINIC_NAME } from "@/lib/clinic";
import type { SchedulingPort } from "@/modules/assistant/contract";
import { createRestConnector } from "./rest";
import { createInternalConnector, type InternalConnectorOptions } from "./internal";

/** The customer's system when SCHEDULING_API_URL is set (Package B), or our own calendar. */
export function schedulingPort(): SchedulingPort {
  const { SCHEDULING_API_URL: url, SCHEDULING_API_KEY: key } = process.env;
  if (!url) return internalScheduling();
  if (!key) throw new Error("SCHEDULING_API_KEY must be set with SCHEDULING_API_URL");
  return createRestConnector({ url, key });
}

/**
 * This app's own calendar, with the clinic's settings. The patient portal uses
 * it too, so the website and WhatsApp follow the same rules.
 */
export function internalScheduling(
  overrides: Partial<InternalConnectorOptions> = {}
): SchedulingPort {
  const slotMinutes = Number(process.env.ASSISTANT_SLOT_MINUTES || 60);
  if (!Number.isInteger(slotMinutes) || slotMinutes < 5 || slotMinutes > 480) {
    throw new Error("ASSISTANT_SLOT_MINUTES must be a whole number from 5 to 480");
  }
  const noticeHours = Number(process.env.ASSISTANT_CHANGE_NOTICE_HOURS || 0);
  if (!Number.isFinite(noticeHours) || noticeHours < 0) {
    throw new Error("ASSISTANT_CHANGE_NOTICE_HOURS must be 0 or more");
  }
  return createInternalConnector({
    clinicName: CLINIC_NAME,
    slotMinutes,
    booking: process.env.ASSISTANT_BOOKING === "pending" ? "pending" : "confirmed",
    minNoticeMinutes: 60,
    maxUpcoming: 3,
    changeNoticeMinutes: noticeHours * 60,
    closedDates: (process.env.ASSISTANT_CLOSED_DATES ?? "").split(",").map((d) => d.trim()),
    ...overrides,
  });
}
