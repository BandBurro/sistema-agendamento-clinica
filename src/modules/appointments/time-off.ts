import type { Prisma } from "@/generated/prisma/client";
import { dateFromDb, dateToDb, timeFromDb } from "@/lib/clinic-time";
import type { TimeRange } from "./rules";

const WHOLE_DAY: TimeRange = { start: "00:00", end: "24:00" };

/** Loads time off between two dates, and returns what blocks a dentist on a date. */
export async function loadTimeOff(
  tx: Pick<Prisma.TransactionClient, "timeOff">,
  from: string,
  to: string
) {
  const entries = await tx.timeOff.findMany({
    where: { startDate: { lte: dateToDb(to) }, endDate: { gte: dateToDb(from) } },
  });
  return (dentistId: string, date: string): TimeRange[] =>
    entries
      .filter((e) => e.dentistId === null || e.dentistId === dentistId)
      .filter((e) => dateFromDb(e.startDate) <= date && date <= dateFromDb(e.endDate))
      .map((e) =>
        e.startTime && e.endTime
          ? { start: timeFromDb(e.startTime), end: timeFromDb(e.endTime) }
          : WHOLE_DAY
      );
}
