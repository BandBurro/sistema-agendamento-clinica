import { toMinutes, fromMinutes, weekdayOf } from "@/lib/clinic-time";

export interface TimeRange {
  start: string; // "HH:mm"
  end: string; // "HH:mm"
}

export interface WorkingPeriod extends TimeRange {
  day: string; // "MONDAY"
}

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
