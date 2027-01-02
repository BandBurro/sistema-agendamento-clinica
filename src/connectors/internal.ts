/**
 * Package A connector: the scheduling contract on top of this app's database.
 *
 * It queries Prisma directly because the patients, dentists and appointments
 * modules do not exist yet. When they do, the queries move behind them.
 */
import { reportError } from "@/lib/report-error";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { acceptedNow, privacyNotice } from "@/lib/privacy-notice";
import { Prisma } from "@/generated/prisma/client";
import type { AppointmentStatus as DbStatus } from "@/generated/prisma/client";
import {
  addDays,
  clinicNow,
  CLINIC_TIMEZONE,
  dateFromDb,
  dateToDb,
  isNationalHoliday,
  timeFromDb,
  timeToDb,
  toMinutes,
} from "@/lib/clinic-time";
import { dropWaitingNews } from "@/services/notification";
import { phoneVariants } from "@/lib/phone";
import { FREES_TIME } from "@/types";
import { audit } from "@/lib/audit";
import { BookingError, lockCalendar, toRange } from "@/modules/appointments/booking";
import { loadTimeOff } from "@/modules/appointments/time-off";
import { BOOKABLE } from "@/modules/professionals";
import { joinWaitlist, leaveWaitlist } from "@/modules/waitlist-entries";
import { freeSlots, overlaps, parseWorkingHours } from "@/modules/appointments/rules";
import {
  askEarlierTimeInputSchema,
  bookInputSchema,
  cancelInputSchema,
  confirmAttendanceInputSchema,
  CONTRACT_VERSION,
  findPatientsByPhoneInputSchema,
  findSlotsInputSchema,
  listAppointmentsInputSchema,
  registerPatientInputSchema,
  rescheduleInputSchema,
  SchedulingError,
  type Appointment,
  type AppointmentStatus,
  type SchedulingPort,
  type Slot,
} from "@/modules/assistant/contract";

export interface InternalConnectorOptions {
  clinicName: string;
  slotMinutes: number;
  /** "confirmed" books straight onto the calendar; "pending" waits for staff approval. */
  booking: "confirmed" | "pending";
  /** Shortest time between now and a bookable slot. */
  minNoticeMinutes: number;
  /** Extra days without appointments, "YYYY-MM-DD". National holidays are always closed. */
  closedDates?: string[];
  /** Upcoming appointments a patient may book through the assistant. Ones made by staff don't count. */
  maxUpcoming: number;
  /** Where the patient is. Shown to staff in the appointment's notes and the history. */
  channel?: { name: string; actorId?: string };
  /** Shortest time before an appointment that the patient may still change it. */
  changeNoticeMinutes?: number;
  now?: () => Date;
}

const STATUS_FROM_DB: Record<DbStatus, AppointmentStatus> = {
  REQUESTED: "pending",
  SCHEDULED: "confirmed",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  NO_SHOW: "no_show",
};

const DENTIST_INCLUDE = { user: { select: { name: true } } } as const;
const APPOINTMENT_INCLUDE = { dentist: { include: DENTIST_INCLUDE } } as const;

type DbAppointment = Prisma.AppointmentGetPayload<{ include: typeof APPOINTMENT_INCLUDE }>;

const toAppointment = (a: DbAppointment): Appointment => ({
  id: a.id,
  patientId: a.patientId,
  professional: { id: a.dentist.id, name: a.dentist.user.name, specialty: a.dentist.specialty },
  date: dateFromDb(a.date),
  start: timeFromDb(a.startTime),
  end: timeFromDb(a.endTime),
  status: STATUS_FROM_DB[a.status],
  attendanceConfirmed: a.attendanceConfirmedAt !== null,
});

type Tx = Prisma.TransactionClient;
interface Place {
  professionalId: string;
  date: string;
  start: string;
  end: string;
}

/** Stored numbers may be masked, so compare digits only. */
const findByPhone = (tx: Pick<Tx, "$queryRaw">, phone: string) =>
  tx.$queryRaw<{ id: string; name: string }[]>`
    SELECT p."id", u."name"
    FROM "Patient" p JOIN "User" u ON u."id" = p."userId"
    WHERE regexp_replace(p."phone", '\\D', '', 'g') IN (${Prisma.join(phoneVariants(phone))})
    ORDER BY u."name"`;

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw new SchedulingError("INVALID", z.prettifyError(result.error));
  return result.data;
}

/** The contract allows only SchedulingError to escape. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof SchedulingError) throw err;
    reportError("scheduling", err);
    throw new SchedulingError("UNAVAILABLE", "Scheduling is unavailable");
  }
}

export function createInternalConnector(options: InternalConnectorOptions): SchedulingPort {
  const now = options.now ?? (() => new Date());
  const channel = options.channel?.name ?? "WhatsApp";
  const actorId = options.channel?.actorId ?? null;
  const via = channel.toLowerCase();

  /** First bookable minute, which may fall on the next day. */
  function earliest() {
    return clinicNow(new Date(now().getTime() + options.minNoticeMinutes * 60_000));
  }

  const isClosed = (date: string) =>
    isNationalHoliday(date) || Boolean(options.closedDates?.includes(date));

  /** Refuses a time that findSlots would not offer. The calendar must be locked. */
  async function assertFree(tx: Tx, place: Place, movingId?: string) {
    const first = earliest();
    const dentist = await tx.dentist.findUniqueOrThrow({
      where: { id: place.professionalId },
      include: {
        user: { select: { active: true } },
        appointments: {
          where: {
            id: { not: movingId },
            date: dateToDb(place.date),
            status: { notIn: FREES_TIME },
          },
          select: { startTime: true, endTime: true },
        },
      },
    });
    const timeOff = await loadTimeOff(tx, place.date, place.date);
    const isFree =
      dentist.seesPatients &&
      dentist.user.active &&
      place.date >= first.date &&
      !isClosed(place.date) &&
      freeSlots({
        date: place.date,
        workingHours: parseWorkingHours(dentist.workingHours),
        booked: [
          ...dentist.appointments.map(toRange),
          ...timeOff(place.professionalId, place.date),
        ],
        slotMinutes: options.slotMinutes,
        notBefore: place.date === first.date ? first.time : undefined,
      }).some((s) => s.start === place.start && s.end === place.end);
    if (!isFree) throw new SchedulingError("CONFLICT", "This slot is no longer free");
  }

  /** The patient's own upcoming appointments, for clash and limit checks. */
  const upcomingOf = (tx: Tx, patientId: string) =>
    tx.appointment.findMany({
      where: {
        patientId,
        date: { gte: dateToDb(clinicNow(now()).date) },
        status: { in: ["REQUESTED", "SCHEDULED"] },
      },
    });

  function assertPatientFree(
    upcoming: { date: Date; startTime: Date; endTime: Date }[],
    place: Place
  ) {
    if (upcoming.some((a) => dateFromDb(a.date) === place.date && overlaps(toRange(a), place))) {
      throw new SchedulingError("INVALID", "The patient already has an appointment then");
    }
  }

  /** The patient's own appointment, locked against other changes. */
  async function loadOwn(tx: Tx, appointmentId: string, patientId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Patient" WHERE "id" = ${patientId} FOR UPDATE`;
    const appointment = await tx.appointment.findUnique({
      where: { id: appointmentId },
      include: APPOINTMENT_INCLUDE,
    });
    if (!appointment) throw new SchedulingError("NOT_FOUND", "Unknown appointment");
    if (appointment.patientId !== patientId) {
      throw new SchedulingError("FORBIDDEN", "Not this patient's appointment");
    }
    return appointment;
  }

  /** Only appointments still ahead, and not too close, can be changed by the patient. */
  function assertChangeable(appointment: DbAppointment) {
    const limit = clinicNow(
      new Date(now().getTime() + (options.changeNoticeMinutes ?? 0) * 60_000)
    );
    const starts = `${dateFromDb(appointment.date)} ${timeFromDb(appointment.startTime)}`;
    if (
      !["REQUESTED", "SCHEDULED"].includes(appointment.status) ||
      starts <= `${limit.date} ${limit.time}`
    ) {
      throw new SchedulingError("FORBIDDEN", "Too late to change this appointment");
    }
  }

  return {
    describe: async () => ({
      contractVersion: CONTRACT_VERSION,
      clinic: { name: options.clinicName, timezone: CLINIC_TIMEZONE },
      capabilities: {
        booking: options.booking,
        reschedule: true,
        cancel: true,
        confirmAttendance: true,
        registerPatient: true,
        earlierTime: true,
      },
      privacyNotice: privacyNotice(),
    }),

    findPatientsByPhone: (raw) =>
      guarded(async () => findByPhone(prisma, parse(findPatientsByPhoneInputSchema, raw).phone)),

    registerPatient: (raw) =>
      guarded(async () => {
        const input = parse(registerPatientInputSchema, raw);
        const { name, phone, dateOfBirth, acceptedPrivacyVersion: accepted } = input;
        if (!dateOfBirth || dateOfBirth > clinicNow(now()).date || dateOfBirth < "1900-01-01") {
          throw new SchedulingError("INVALID", "A valid date of birth is required");
        }
        return prisma.$transaction(async (tx) => {
          // One registration per number at a time, so a retry finds the first
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;
          const known = await findByPhone(tx, phone);
          if (known.length) {
            const same = known.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
            if (same) return same;
            throw new SchedulingError("CONFLICT", "This number is already registered");
          }
          const user = await tx.user.create({
            data: {
              name: name.trim(),
              role: "PATIENT",
              patient: {
                create: {
                  phone: phone.replace(/\D/g, ""),
                  dateOfBirth: dateToDb(dateOfBirth),
                  ...(accepted && acceptedNow("WHATSAPP", accepted, now())),
                },
              },
            },
            select: { name: true, patient: { select: { id: true } } },
          });
          const id = user.patient!.id;
          await audit(tx, actorId, "create", "patient", id, {
            via,
            ...(accepted && { privacy: "accepted" }),
          });
          return { id, name: user.name };
        });
      }),

    listProfessionals: () =>
      guarded(async () => {
        const dentists = await prisma.dentist.findMany({
          where: BOOKABLE,
          include: DENTIST_INCLUDE,
          orderBy: { user: { name: "asc" } },
        });
        return dentists
          .filter((d) => parseWorkingHours(d.workingHours).length > 0)
          .map((d) => ({ id: d.id, name: d.user.name, specialty: d.specialty }));
      }),

    findSlots: (raw) =>
      guarded(async () => {
        const input = parse(findSlotsInputSchema, raw);
        const first = earliest();
        const from = input.from > first.date ? input.from : first.date;
        if (from > input.to) return [];

        const dentists = await prisma.dentist.findMany({
          where: { ...BOOKABLE, id: input.professionalId },
          include: {
            appointments: {
              where: {
                date: { gte: dateToDb(from), lte: dateToDb(input.to) },
                status: { notIn: FREES_TIME },
              },
              select: { date: true, startTime: true, endTime: true },
            },
          },
        });

        const timeOff = await prisma.$transaction((tx) => loadTimeOff(tx, from, input.to));
        const slots: Slot[] = [];
        for (let date = from; date <= input.to; date = addDays(date, 1)) {
          if (isClosed(date)) continue;
          for (const dentist of dentists) {
            const free = freeSlots({
              date,
              workingHours: parseWorkingHours(dentist.workingHours),
              booked: [
                ...dentist.appointments.filter((a) => dateFromDb(a.date) === date).map(toRange),
                ...timeOff(dentist.id, date),
              ],
              slotMinutes: options.slotMinutes,
              notBefore: date === first.date ? first.time : undefined,
            });
            slots.push(...free.map((s) => ({ professionalId: dentist.id, date, ...s })));
          }
        }
        return slots
          .filter((s) => !input.startsFrom || s.start >= input.startsFrom)
          .filter((s) => !input.startsBefore || s.start < input.startsBefore)
          .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`))
          .slice(0, input.limit);
      }),

    book: (raw) =>
      guarded(async () => {
        const input = parse(bookInputSchema, raw);
        return prisma.$transaction(async (tx) => {
          if (!(await lockCalendar(tx, input.professionalId, input.patientId))) {
            throw new SchedulingError("NOT_FOUND", "Unknown professional or patient");
          }

          const repeat = await tx.appointment.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            include: APPOINTMENT_INCLUDE,
          });
          if (repeat) return toAppointment(repeat);

          await assertFree(tx, input);
          const upcoming = await upcomingOf(tx, input.patientId);
          assertPatientFree(upcoming, input);
          if (upcoming.filter((a) => a.idempotencyKey).length >= options.maxUpcoming) {
            throw new SchedulingError(
              "FORBIDDEN",
              "The patient has too many upcoming appointments"
            );
          }

          const created = await tx.appointment.create({
            data: {
              patientId: input.patientId,
              dentistId: input.professionalId,
              date: dateToDb(input.date),
              startTime: timeToDb(input.start),
              endTime: timeToDb(input.end),
              status: options.booking === "confirmed" ? "SCHEDULED" : "REQUESTED",
              notes: `[${channel}] ${input.note ?? ""}`.trim(),
              idempotencyKey: input.idempotencyKey,
            },
            include: APPOINTMENT_INCLUDE,
          });
          await audit(tx, actorId, "create", "appointment", created.id, { via });
          return toAppointment(created);
        });
      }),

    listAppointments: (raw) =>
      guarded(async () => {
        const input = parse(listAppointmentsInputSchema, raw);
        const today = clinicNow(now());
        const appointments = await prisma.appointment.findMany({
          where: {
            patientId: input.patientId,
            date: { gte: dateToDb(input.from ?? today.date) },
          },
          include: APPOINTMENT_INCLUDE,
          orderBy: [{ date: "asc" }, { startTime: "asc" }],
        });
        return appointments
          .map(toAppointment)
          .filter((a) => input.from || a.date > today.date || a.end > today.time)
          .filter((a) => !input.statuses || input.statuses.includes(a.status))
          .slice(0, input.limit);
      }),

    reschedule: (raw) =>
      guarded(async () => {
        const input = parse(rescheduleInputSchema, raw);
        return prisma.$transaction(async (tx) => {
          const found = await tx.appointment.findUnique({ where: { id: input.appointmentId } });
          const professionalId = input.professionalId ?? found?.dentistId;
          if (!professionalId || !(await lockCalendar(tx, professionalId, input.patientId))) {
            throw new SchedulingError("NOT_FOUND", "Unknown appointment or professional");
          }
          const before = await loadOwn(tx, input.appointmentId, input.patientId);
          const from = { date: dateFromDb(before.date), ...toRange(before) };
          const place = { ...input, professionalId };
          if (
            before.dentistId === professionalId &&
            from.date === input.date &&
            from.start === input.start &&
            before.status !== "CANCELLED"
          ) {
            return toAppointment(before); // a retry
          }
          assertChangeable(before);
          if (toMinutes(from.end) - toMinutes(from.start) !== options.slotMinutes) {
            throw new SchedulingError("FORBIDDEN", "This appointment has a special length");
          }
          await assertFree(tx, place, before.id);
          const others = await upcomingOf(tx, input.patientId);
          assertPatientFree(
            others.filter((a) => a.id !== before.id),
            place
          );

          const updated = await tx.appointment.update({
            where: { id: before.id },
            data: {
              dentistId: professionalId,
              date: dateToDb(input.date),
              startTime: timeToDb(input.start),
              endTime: timeToDb(input.end),
              attendanceConfirmedAt: null,
              arrivedAt: null,
              calledAt: null,
              ...(options.booking === "pending" && { status: "REQUESTED" }),
            },
            include: APPOINTMENT_INCLUDE,
          });
          await dropWaitingNews(tx, before.id);
          await audit(tx, actorId, "update", "appointment", before.id, {
            via,
            from: `${from.date} ${from.start}`,
            to: `${input.date} ${input.start}`,
          });
          return toAppointment(updated);
        });
      }),

    cancel: (raw) =>
      guarded(async () => {
        const input = parse(cancelInputSchema, raw);
        return prisma.$transaction(async (tx) => {
          const before = await loadOwn(tx, input.appointmentId, input.patientId);
          if (before.status === "CANCELLED") return toAppointment(before);
          assertChangeable(before);
          const reason = `[${channel}] Cancelada pelo paciente${input.reason ? `: ${input.reason}` : ""}`;
          const updated = await tx.appointment.update({
            where: { id: before.id },
            data: {
              status: "CANCELLED",
              notes: before.notes ? `${before.notes}\n${reason}` : reason,
            },
            include: APPOINTMENT_INCLUDE,
          });
          await dropWaitingNews(tx, before.id);
          await audit(tx, actorId, "update", "appointment", before.id, {
            via,
            status: [before.status, "CANCELLED"],
          });
          return toAppointment(updated);
        });
      }),

    confirmAttendance: (raw) =>
      guarded(async () => {
        const input = parse(confirmAttendanceInputSchema, raw);
        return prisma.$transaction(async (tx) => {
          const before = await loadOwn(tx, input.appointmentId, input.patientId);
          if (before.attendanceConfirmedAt) return toAppointment(before);
          const today = clinicNow(now());
          if (
            before.status !== "SCHEDULED" ||
            `${dateFromDb(before.date)} ${timeFromDb(before.endTime)}` <=
              `${today.date} ${today.time}`
          ) {
            throw new SchedulingError("FORBIDDEN", "Only an upcoming confirmed appointment");
          }
          const updated = await tx.appointment.update({
            where: { id: before.id },
            data: { attendanceConfirmedAt: now() },
            include: APPOINTMENT_INCLUDE,
          });
          await audit(tx, actorId, "update", "appointment", before.id, {
            via,
            attendance: true,
          });
          return toAppointment(updated);
        });
      }),

    askEarlierTime: (raw) =>
      guarded(async () => {
        const { appointmentId, patientId, wanted } = parse(askEarlierTimeInputSchema, raw);
        const own = await prisma.$transaction((tx) => loadOwn(tx, appointmentId, patientId));
        if (wanted) {
          try {
            await joinWaitlist({ appointmentId }, actorId, { ownerId: patientId, via, now: now() });
          } catch (err) {
            if (!(err instanceof BookingError)) throw err;
            throw new SchedulingError("FORBIDDEN", "Too late to bring this appointment forward");
          }
        } else {
          await leaveWaitlist({ appointmentId, patientId }, actorId, via);
        }
        return toAppointment(own);
      }),
  };
}
