/**
 * Package A connector: the scheduling contract on top of this app's database.
 *
 * It queries Prisma directly because the patients, dentists and appointments
 * modules do not exist yet. When they do, the queries move behind them.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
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
} from "@/lib/clinic-time";
import { phoneVariants } from "@/lib/phone";
import { freeSlots, overlaps } from "@/modules/appointments/rules";
import {
  bookInputSchema,
  CONTRACT_VERSION,
  findPatientsByPhoneInputSchema,
  findSlotsInputSchema,
  listAppointmentsInputSchema,
  localTimeSchema,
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
  now?: () => Date;
}

const STATUS_FROM_DB: Record<DbStatus, AppointmentStatus> = {
  REQUESTED: "pending",
  SCHEDULED: "confirmed",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

// Dentist.workingHours is untyped JSON; a malformed entry must not offer bad slots
const workingHoursSchema = z
  .array(z.object({ day: z.string(), start: localTimeSchema, end: localTimeSchema }))
  .catch([]);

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
  attendanceConfirmed: false,
});

const toRange = (a: { startTime: Date; endTime: Date }) => ({
  start: timeFromDb(a.startTime),
  end: timeFromDb(a.endTime),
});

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
    console.error("[scheduling]", err);
    throw new SchedulingError("UNAVAILABLE", "Scheduling is unavailable");
  }
}

export function createInternalConnector(options: InternalConnectorOptions): SchedulingPort {
  const now = options.now ?? (() => new Date());

  /** First bookable minute, which may fall on the next day. */
  function earliest() {
    return clinicNow(new Date(now().getTime() + options.minNoticeMinutes * 60_000));
  }

  const isClosed = (date: string) =>
    isNationalHoliday(date) || Boolean(options.closedDates?.includes(date));

  const unsupported = async () => {
    throw new SchedulingError("UNSUPPORTED", "Not available for this clinic");
  };

  return {
    describe: async () => ({
      contractVersion: CONTRACT_VERSION,
      clinic: { name: options.clinicName, timezone: CLINIC_TIMEZONE },
      capabilities: {
        booking: options.booking,
        reschedule: false,
        cancel: false,
        confirmAttendance: false,
        registerPatient: false,
      },
    }),

    findPatientsByPhone: (raw) =>
      guarded(async () => {
        const { phone } = parse(findPatientsByPhoneInputSchema, raw);
        // Stored numbers may be masked, so compare digits only
        return prisma.$queryRaw<{ id: string; name: string }[]>`
          SELECT p."id", u."name"
          FROM "Patient" p JOIN "User" u ON u."id" = p."userId"
          WHERE regexp_replace(p."phone", '\\D', '', 'g') IN (${Prisma.join(phoneVariants(phone))})
          ORDER BY u."name"`;
      }),

    listProfessionals: () =>
      guarded(async () => {
        const dentists = await prisma.dentist.findMany({
          where: { user: { active: true } },
          include: DENTIST_INCLUDE,
          orderBy: { user: { name: "asc" } },
        });
        return dentists
          .filter((d) => workingHoursSchema.parse(d.workingHours).length > 0)
          .map((d) => ({ id: d.id, name: d.user.name, specialty: d.specialty }));
      }),

    findSlots: (raw) =>
      guarded(async () => {
        const input = parse(findSlotsInputSchema, raw);
        const first = earliest();
        const from = input.from > first.date ? input.from : first.date;
        if (from > input.to) return [];

        const dentists = await prisma.dentist.findMany({
          where: { user: { active: true }, id: input.professionalId },
          include: {
            appointments: {
              where: {
                date: { gte: dateToDb(from), lte: dateToDb(input.to) },
                status: { not: "CANCELLED" },
              },
              select: { date: true, startTime: true, endTime: true },
            },
          },
        });

        const slots: Slot[] = [];
        for (let date = from; date <= input.to; date = addDays(date, 1)) {
          if (isClosed(date)) continue;
          for (const dentist of dentists) {
            const free = freeSlots({
              date,
              workingHours: workingHoursSchema.parse(dentist.workingHours),
              booked: dentist.appointments.filter((a) => dateFromDb(a.date) === date).map(toRange),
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
          // Locking the dentist, then the patient, makes the checks below hold
          // until the insert: a second booking waits here and sees this one.
          const dentists = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "Dentist" WHERE "id" = ${input.professionalId} FOR UPDATE`;
          const patients = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "Patient" WHERE "id" = ${input.patientId} FOR UPDATE`;
          if (!dentists.length || !patients.length) {
            throw new SchedulingError("NOT_FOUND", "Unknown professional or patient");
          }

          const repeat = await tx.appointment.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            include: APPOINTMENT_INCLUDE,
          });
          if (repeat) return toAppointment(repeat);

          const first = earliest();
          const dentist = await tx.dentist.findUniqueOrThrow({
            where: { id: input.professionalId },
            include: {
              user: { select: { active: true } },
              appointments: {
                where: { date: dateToDb(input.date), status: { not: "CANCELLED" } },
                select: { startTime: true, endTime: true },
              },
            },
          });
          const isFree =
            dentist.user.active &&
            input.date >= first.date &&
            !isClosed(input.date) &&
            freeSlots({
              date: input.date,
              workingHours: workingHoursSchema.parse(dentist.workingHours),
              booked: dentist.appointments.map(toRange),
              slotMinutes: options.slotMinutes,
              notBefore: input.date === first.date ? first.time : undefined,
            }).some((s) => s.start === input.start && s.end === input.end);
          if (!isFree) throw new SchedulingError("CONFLICT", "This slot is no longer free");

          const upcoming = await tx.appointment.findMany({
            where: {
              patientId: input.patientId,
              date: { gte: dateToDb(clinicNow(now()).date) },
              status: { in: ["REQUESTED", "SCHEDULED"] },
            },
          });
          if (
            upcoming.some((a) => dateFromDb(a.date) === input.date && overlaps(toRange(a), input))
          ) {
            throw new SchedulingError("INVALID", "The patient already has an appointment then");
          }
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
              notes: input.note ? `[WhatsApp] ${input.note}` : "[WhatsApp]",
              idempotencyKey: input.idempotencyKey,
            },
            include: APPOINTMENT_INCLUDE,
          });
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

    registerPatient: unsupported,
    reschedule: unsupported,
    cancel: unsupported,
    confirmAttendance: unsupported,
  };
}
