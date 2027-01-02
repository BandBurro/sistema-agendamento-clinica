/** Joining and leaving the waitlist. Apart from waitlist.ts because the connector needs only this. */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { clinicNow, dateFromDb, dateToDb, timeFromDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { BookingError } from "@/modules/appointments/booking";
import { isDate } from "@/modules/appointments/rules";

/** Statuses of an appointment that can still be brought forward. */
export const CHANGEABLE = ["REQUESTED", "SCHEDULED"] as const;

const id = z.string().min(1);
export const joinSchema = z.union([
  z.object({ appointmentId: id }),
  z.object({
    patientId: id,
    specialty: z.string().trim().min(1),
    dentistId: id.nullish().transform((v) => v ?? null),
    until: z
      .string()
      .refine(isDate)
      .nullish()
      .transform((v) => v ?? null),
  }),
]);
type Join = z.output<typeof joinSchema>;

/** Adds a patient, or finds them already there for the same appointment. */
export async function joinWaitlist(
  join: Join,
  actorId: string | null,
  { ownerId, via, now = new Date() }: { ownerId?: string; via?: string; now?: Date } = {}
) {
  return prisma.$transaction(async (tx) => {
    let data: Prisma.WaitlistEntryUncheckedCreateInput;
    if ("appointmentId" in join) {
      const { appointmentId } = join;
      await tx.$queryRaw`SELECT "id" FROM "Appointment" WHERE "id" = ${appointmentId} FOR UPDATE`;
      const appointment = await tx.appointment.findUnique({
        where: { id: appointmentId },
        include: { dentist: true, waitlistEntry: { select: { id: true } } },
      });
      if (!appointment || (ownerId && appointment.patientId !== ownerId)) {
        throw new BookingError("Agendamento não encontrado.", 404);
      }
      if (appointment.waitlistEntry) return appointment.waitlistEntry;
      const today = clinicNow(now);
      const started =
        `${dateFromDb(appointment.date)} ${timeFromDb(appointment.startTime)}` <=
        `${today.date} ${today.time}`;
      if (started || !CHANGEABLE.some((status) => status === appointment.status)) {
        throw new BookingError("Essa consulta não pode mais ser adiantada.", 409);
      }
      const { patientId, dentistId, dentist } = appointment;
      data = { appointmentId, patientId, dentistId, specialty: dentist.specialty };
    } else {
      const { patientId, dentistId, specialty, until } = join;
      const [patient, dentist] = await Promise.all([
        tx.patient.findUnique({ where: { id: patientId } }),
        dentistId ? tx.dentist.findUnique({ where: { id: dentistId } }) : null,
      ]);
      if (!patient || patient.anonymizedAt || (dentistId && !dentist)) {
        throw new BookingError("Profissional ou paciente não encontrado.", 404);
      }
      data = {
        patientId,
        dentistId,
        specialty: dentist?.specialty ?? specialty,
        until: until && dateToDb(until),
      };
    }
    const entry = await tx.waitlistEntry.create({ data, select: { id: true } });
    // Entries go away once served, so the log says whose it was
    await audit(tx, actorId, "create", "waitlist", entry.id, {
      patientId: data.patientId,
      ...(via && { via }),
    });
    return entry;
  });
}

export async function leaveWaitlist(
  where: Prisma.WaitlistEntryWhereInput,
  actorId: string | null,
  via?: string
) {
  return prisma.$transaction(async (tx) => {
    const entries = await tx.waitlistEntry.findMany({
      where,
      select: { id: true, patientId: true },
    });
    for (const entry of entries) {
      await tx.waitlistEntry.delete({ where: { id: entry.id } });
      await audit(tx, actorId, "delete", "waitlist", entry.id, {
        patientId: entry.patientId,
        ...(via && { via }),
      });
    }
    return entries.length > 0;
  });
}
