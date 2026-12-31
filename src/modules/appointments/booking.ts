/** Checks every appointment must pass before it takes a place on the calendar. */
import { Prisma } from "@/generated/prisma/client";
import { clinicNow, dateFromDb, dateToDb, timeFromDb } from "@/lib/clinic-time";
import { loadTimeOff } from "./time-off";
import { isDate, isTime, overlaps, parseWorkingHours, worksDuring, type TimeRange } from "./rules";

type Tx = Prisma.TransactionClient;

/** A refusal to show to the person booking. */
export class BookingError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

export interface Placement extends TimeRange {
  dentistId: string;
  patientId: string;
  date: string; // "YYYY-MM-DD"
  /** The appointment being changed, which cannot clash with itself. */
  appointmentId?: string;
}

/**
 * Makes other bookings for this dentist or patient wait until the transaction
 * ends, so what the checks saw stays true. Always in this order, to avoid
 * deadlocks. Returns false if either does not exist.
 */
export async function lockCalendar(tx: Tx, dentistId: string, patientId: string): Promise<boolean> {
  const dentists = await tx.$queryRaw<unknown[]>`
    SELECT "id" FROM "Dentist" WHERE "id" = ${dentistId} FOR UPDATE`;
  const patients = await tx.$queryRaw<unknown[]>`
    SELECT "id" FROM "Patient" WHERE "id" = ${patientId} FOR UPDATE`;
  return dentists.length > 0 && patients.length > 0;
}

/**
 * Refuses malformed, past or out-of-hours times. Staff may record something
 * from earlier today; patients may only ask for the future.
 */
export async function assertValidTime(
  tx: Tx,
  place: Placement,
  byPatient: boolean,
  now = new Date()
) {
  const { dentistId, date, start, end } = place;
  if (!isDate(date) || !isTime(start) || !isTime(end)) {
    throw new BookingError("Data ou horário inválido.", 400);
  }
  if (end <= start) throw new BookingError("O fim deve ser depois do início.", 400);

  const today = clinicNow(now);
  if (date < today.date || (byPatient && date === today.date && start <= today.time)) {
    throw new BookingError("Não é possível agendar no passado.", 400);
  }

  const dentist = await tx.dentist.findUniqueOrThrow({
    where: { id: dentistId },
    include: { user: { select: { active: true } } },
  });
  if (!dentist.user.active) throw new BookingError("Este dentista não está atendendo.", 409);
  const timeOff = await loadTimeOff(tx, date, date);
  if (timeOff(dentistId, date).some((off) => overlaps(place, off))) {
    throw new BookingError("Há uma folga ou fechamento nesse horário.", 409);
  }
  if (!worksDuring(parseWorkingHours(dentist.workingHours), date, place)) {
    throw new BookingError("O dentista não atende nesse dia e horário.", 409);
  }
}

/**
 * Refuses a time the dentist or the patient already has taken. Requests hold
 * their time too, except when `confirmedOnly`: approving one of two old
 * requests for the same time must be possible.
 */
export async function assertNoClash(tx: Tx, place: Placement, confirmedOnly = false) {
  const others = await tx.appointment.findMany({
    where: {
      id: { not: place.appointmentId },
      date: dateToDb(place.date),
      status: { notIn: confirmedOnly ? ["CANCELLED", "REQUESTED"] : ["CANCELLED"] },
      OR: [{ dentistId: place.dentistId }, { patientId: place.patientId }],
    },
    select: { dentistId: true, startTime: true, endTime: true },
  });
  const clash = others.find((a) => overlaps(place, toRange(a)));
  if (!clash) return;

  const { start, end } = toRange(clash);
  const who = clash.dentistId === place.dentistId ? "O dentista" : "O paciente";
  throw new BookingError(`${who} já tem consulta das ${start} às ${end}.`, 409);
}

export const toRange = (a: { startTime: Date; endTime: Date }): TimeRange => ({
  start: timeFromDb(a.startTime),
  end: timeFromDb(a.endTime),
});

export const toPlacement = (a: {
  id: string;
  dentistId: string;
  patientId: string;
  date: Date;
  startTime: Date;
  endTime: Date;
}): Placement => ({
  appointmentId: a.id,
  dentistId: a.dentistId,
  patientId: a.patientId,
  date: dateFromDb(a.date),
  ...toRange(a),
});
