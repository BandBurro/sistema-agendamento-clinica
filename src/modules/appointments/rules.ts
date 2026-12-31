import { z } from "zod";
import { toMinutes, fromMinutes, weekdayOf } from "@/lib/clinic-time";

export interface TimeRange {
  start: string; // "HH:mm"
  end: string; // "HH:mm"
}

export interface WorkingPeriod extends TimeRange {
  day: string; // "MONDAY"
}

export const isTime = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** A real calendar date written "YYYY-MM-DD". */
export const isDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const time = z.string().refine(isTime);
const workingHoursSchema = z.array(z.object({ day: z.string(), start: time, end: time })).catch([]);

/** Dentist.workingHours is untyped JSON; a malformed one counts as not working. */
export const parseWorkingHours = (value: unknown): WorkingPeriod[] =>
  workingHoursSchema.parse(value);

/** Whether one working period covers the whole range. */
export const worksDuring = (hours: WorkingPeriod[], date: string, range: TimeRange) =>
  hours.some((p) => p.day === weekdayOf(date) && p.start <= range.start && range.end <= p.end);

export const overlaps = (a: TimeRange, b: TimeRange) => a.start < b.end && b.start < a.end;

/**
 * Free slots for one dentist on one date: working hours cut into slots, minus
 * anything booked. On the current day, slots before `notBefore` are dropped.
 */
export function freeSlots(input: {
  date: string;
  workingHours: WorkingPeriod[];
  booked: TimeRange[];
  slotMinutes: number;
  notBefore?: string;
}): TimeRange[] {
  const { date, workingHours, booked, slotMinutes, notBefore } = input;
  const day = weekdayOf(date);
  const starts = new Set<number>();

  for (const period of workingHours) {
    if (period.day !== day) continue;
    const end = toMinutes(period.end);
    for (let at = toMinutes(period.start); at + slotMinutes <= end; at += slotMinutes) {
      starts.add(at);
    }
  }

  return [...starts]
    .sort((a, b) => a - b)
    .map((at) => ({ start: fromMinutes(at), end: fromMinutes(at + slotMinutes) }))
    .filter((slot) => !notBefore || slot.start >= notBefore)
    .filter((slot) => !booked.some((b) => overlaps(slot, b)));
}

/** A dentist's profile before an admin fills it. Without hours nobody can book them. */
export const NEW_DENTIST = { specialty: "Clínica Geral", workingHours: [] };
