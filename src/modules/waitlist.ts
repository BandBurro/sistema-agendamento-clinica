/** Patients who want a time that is taken now, matched with the times that free up. */
import { z } from "zod";
import { internalScheduling } from "@/connectors";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import {
  addDays,
  clinicNow,
  clinicToday,
  dateFromDb,
  dateToDb,
  fromMinutes,
  timeFromDb,
  timeToDb,
  toMinutes,
} from "@/lib/clinic-time";
import { phoneVariants } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { sameSpecialty } from "@/lib/specialties";
import {
  assertNoClash,
  assertValidTime,
  BookingError,
  lockCalendar,
  toRange,
} from "@/modules/appointments/booking";
import { APPOINTMENT_INCLUDE } from "@/modules/appointments/include";
import { isDate, isTime, overlaps } from "@/modules/appointments/rules";
import { HANDOFF_MS, NEVER } from "@/modules/assistant";
import type { Professional } from "@/modules/assistant/contract";
import { findSlotsAmong } from "@/modules/assistant/slots";
import { describeSlot } from "@/modules/assistant/tools";
import { queueAppointmentNews } from "@/services/notification";
import { FREES_TIME, type AppointmentWithRelations } from "@/types";

/** How far ahead to look for a free time. */
const DAYS_AHEAD = 30;
const CHOICES = 3;
const MAX_LISTED = 50;
/** A reply this long after an offer is about something else. */
const ANSWER_WITHIN_MS = 24 * 60 * 60_000;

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
export const slotSchema = z.object({
  professionalId: id,
  date: z.string().refine(isDate),
  start: z.string().refine(isTime),
});
type Join = z.output<typeof joinSchema>;
type SlotChoice = z.output<typeof slotSchema>;

const INCLUDE = {
  patient: {
    select: {
      id: true,
      phone: true,
      anonymizedAt: true,
      user: { select: { name: true } },
    },
  },
  dentist: { select: { id: true, user: { select: { name: true } } } },
  appointment: true,
} as const;
type Entry = Prisma.WaitlistEntryGetPayload<{ include: typeof INCLUDE }>;

const CHANGEABLE = ["REQUESTED", "SCHEDULED"] as const;

/** Adds a patient, or finds them already there for the same appointment. */
export async function joinWaitlist(join: Join, actorId: string, ownerId?: string) {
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
      const now = clinicNow(new Date());
      const started =
        `${dateFromDb(appointment.date)} ${timeFromDb(appointment.startTime)}` <=
        `${now.date} ${now.time}`;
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
    await audit(tx, actorId, "create", "waitlist", entry.id, { patientId: data.patientId });
    return entry;
  });
}

export async function leaveWaitlist(where: Prisma.WaitlistEntryWhereInput, actorId: string) {
  return prisma.$transaction(async (tx) => {
    const entries = await tx.waitlistEntry.findMany({
      where,
      select: { id: true, patientId: true },
    });
    for (const entry of entries) {
      await tx.waitlistEntry.delete({ where: { id: entry.id } });
      await audit(tx, actorId, "delete", "waitlist", entry.id, { patientId: entry.patientId });
    }
    return entries.length > 0;
  });
}

/** Entries that can still be served, the ones waiting longest first. */
const stillWaiting = (): Prisma.WaitlistEntryWhereInput => {
  const today = dateToDb(clinicToday());
  return {
    patient: { anonymizedAt: null },
    AND: [
      { OR: [{ until: null }, { until: { gte: today } }] },
      {
        OR: [
          { appointmentId: null },
          { appointment: { status: { in: [...CHANGEABLE] }, date: { gte: today } } },
        ],
      },
    ],
  };
};

/** The soonest free times that suit an entry. */
async function choicesFor(entry: Entry, everyone: Professional[]) {
  const today = clinicToday();
  const current = entry.appointment && {
    date: dateFromDb(entry.appointment.date),
    ...toRange(entry.appointment),
  };
  // An appointment keeps its length, so it needs a gap at least that long
  const port = internalScheduling(
    current ? { slotMinutes: toMinutes(current.end) - toMinutes(current.start) } : {}
  );
  const to = [
    addDays(today, DAYS_AHEAD),
    ...(entry.until ? [dateFromDb(entry.until)] : []),
    ...(current ? [current.date] : []),
  ].sort()[0];
  const professionals = everyone.filter((p) =>
    entry.dentistId
      ? p.id === entry.dentistId
      : p.specialty && sameSpecialty(p.specialty, entry.specialty)
  );
  const [slots, own] = await Promise.all([
    findSlotsAmong(port, professionals, { from: today, to, limit: 50 }),
    prisma.appointment.findMany({
      where: {
        patientId: entry.patientId,
        id: { not: entry.appointmentId ?? undefined },
        date: { gte: dateToDb(today), lte: dateToDb(to) },
        status: { notIn: FREES_TIME },
      },
    }),
  ]);
  return slots
    .filter((s) => !own.some((a) => dateFromDb(a.date) === s.date && overlaps(toRange(a), s)))
    .filter((s) => !current || `${s.date} ${s.start}` < `${current.date} ${current.start}`)
    .slice(0, CHOICES)
    .map((s) => ({
      professionalId: s.professionalId,
      professional: professionals.find((p) => p.id === s.professionalId)!.name,
      date: s.date,
      start: s.start,
      end: s.end,
    }));
}

export async function listWaitlist() {
  const entries = await prisma.waitlistEntry.findMany({
    where: stillWaiting(),
    include: INCLUDE,
    orderBy: { createdAt: "asc" },
    take: MAX_LISTED,
  });
  const everyone = await internalScheduling().listProfessionals();
  return Promise.all(
    entries.map(async (entry) => ({
      id: entry.id,
      patient: entry.patient.user.name,
      phone: entry.patient.phone,
      specialty: entry.specialty,
      professional: entry.dentist?.user.name ?? null,
      until: entry.until && dateFromDb(entry.until),
      current: entry.appointment && {
        date: dateFromDb(entry.appointment.date),
        start: timeFromDb(entry.appointment.startTime),
      },
      since: entry.createdAt.toISOString(),
      offeredAt: entry.offeredAt?.toISOString() ?? null,
      answeredAt: entry.answeredAt?.toISOString() ?? null,
      choices: await choicesFor(entry, everyone),
    }))
  );
}
export type WaitlistItem = Awaited<ReturnType<typeof listWaitlist>>[number];

const load = async (entryId: string) => {
  const entry = await prisma.waitlistEntry.findFirst({
    where: { id: entryId, ...stillWaiting() },
    include: INCLUDE,
  });
  if (!entry) throw new BookingError("Esse pedido não está mais na lista.", 404);
  return entry;
};

/** Queues a WhatsApp message about a free time. Nothing is held for the patient. */
export async function offerSlot(entryId: string, slot: SlotChoice, actorId: string) {
  const entry = await load(entryId);
  const choice = (await choicesFor(entry, await internalScheduling().listProfessionals())).find(
    (c) =>
      c.professionalId === slot.professionalId && c.date === slot.date && c.start === slot.start
  );
  if (!choice) throw new BookingError("Esse horário não está mais livre.", 409);
  const stopped = await prisma.assistantConversation.count({
    where: { phone: { in: phoneVariants(entry.patient.phone) }, pausedUntil: NEVER },
  });
  if (stopped) {
    throw new BookingError("Esse paciente pediu para não receber mensagens. Ligue para ele.", 409);
  }

  await prisma.$transaction(async (tx) => {
    await tx.waitlistEntry.update({
      where: { id: entryId },
      data: { offeredAt: new Date(), answeredAt: null },
    });
    await tx.notification.create({
      data: {
        patientId: entry.patientId,
        phone: entry.patient.phone,
        message:
          `📅 *Surgiu um horário!*\n\n` +
          `Olá, ${entry.patient.user.name}! Temos uma vaga ${describeSlot(choice, choice.professional)}.\n\n` +
          `Se quiser, responda esta mensagem e a recepção confirma com você. ` +
          `O horário fica com quem responder primeiro.`,
        // The time will probably be gone if this cannot be sent soon
        expiresAt: new Date(Date.now() + 2 * 60 * 60_000),
      },
    });
    await audit(tx, actorId, "update", "waitlist", entryId, {
      offered: `${choice.date} ${choice.start}`,
    });
  });
}

/** Books the time for the patient, or brings their appointment forward to it. */
export async function bookFromWaitlist(entryId: string, slot: SlotChoice, actorId: string) {
  const { patientId } = await load(entryId);
  return prisma.$transaction(async (tx) => {
    if (!(await lockCalendar(tx, slot.professionalId, patientId))) {
      throw new BookingError("Profissional ou paciente não encontrado.", 404);
    }
    const entry = await tx.waitlistEntry.findFirst({
      where: { id: entryId, ...stillWaiting() },
      include: INCLUDE,
    });
    if (!entry) throw new BookingError("Esse pedido não está mais na lista.", 404);

    const before = entry.appointment && toRange(entry.appointment);
    const minutes = before
      ? toMinutes(before.end) - toMinutes(before.start)
      : Number(process.env.ASSISTANT_SLOT_MINUTES || 60);
    const place = {
      appointmentId: entry.appointmentId ?? undefined,
      dentistId: slot.professionalId,
      patientId,
      date: slot.date,
      start: slot.start,
      end: fromMinutes(toMinutes(slot.start) + minutes),
    };
    await assertValidTime(tx, place);
    await assertNoClash(tx, place);

    const when = {
      dentistId: place.dentistId,
      date: dateToDb(place.date),
      startTime: timeToDb(place.start),
      endTime: timeToDb(place.end),
      status: "SCHEDULED" as const,
    };
    // Out of the list first, so that the answer shows the appointment without it
    await tx.waitlistEntry.delete({ where: { id: entryId } });
    const booked = entry.appointmentId
      ? await tx.appointment.update({
          where: { id: entry.appointmentId },
          data: { ...when, attendanceConfirmedAt: null, arrivedAt: null, calledAt: null },
          include: APPOINTMENT_INCLUDE,
        })
      : await tx.appointment.create({
          data: { ...when, patientId },
          include: APPOINTMENT_INCLUDE,
        });
    await queueAppointmentNews(tx, booked as unknown as AppointmentWithRelations, {
      statusChanged: true,
    });
    await audit(tx, actorId, entry.appointmentId ? "update" : "create", "appointment", booked.id, {
      via: "waitlist",
      ...(entry.appointment && {
        from: `${dateFromDb(entry.appointment.date)} ${before!.start}`,
      }),
      to: `${place.date} ${place.start}`,
    });
    return booked;
  });
}

/**
 * When a message answers an offer, staff take the conversation: the assistant
 * knows nothing about it. Returns who answered, once per offer.
 */
export async function answerOffer(
  phone: string,
  conversationId: string,
  now = new Date()
): Promise<string | null> {
  const [answered] = await prisma.$queryRaw<{ name: string }[]>`
    UPDATE "WaitlistEntry" w SET "answeredAt" = ${now}
    FROM "Patient" p JOIN "User" u ON u."id" = p."userId"
    WHERE p."id" = w."patientId" AND w."answeredAt" IS NULL
      AND w."offeredAt" > ${new Date(now.getTime() - ANSWER_WITHIN_MS)}
      AND regexp_replace(p."phone", '\\D', '', 'g') = ANY(${phoneVariants(phone)})
    RETURNING u."name"`;
  if (!answered) return null;
  await prisma.assistantConversation.updateMany({
    where: { id: conversationId, OR: [{ pausedUntil: null }, { pausedUntil: { lt: NEVER } }] },
    data: { pausedUntil: new Date(now.getTime() + HANDOFF_MS) },
  });
  return answered.name;
}
