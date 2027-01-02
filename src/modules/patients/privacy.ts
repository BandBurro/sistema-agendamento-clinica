/** A person's rights over their data (LGPD, art. 18): a copy, and removal. */
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { clinicToday, dateFromDb, dateToDb, timeFromDb } from "@/lib/clinic-time";
import { phoneVariants } from "@/lib/phone";
import { prisma } from "@/lib/prisma";

/** This patient's WhatsApp conversation, unless the number is shared with another patient. */
async function ownConversation(tx: Prisma.TransactionClient, patientId: string, phone: string) {
  const variants = phoneVariants(phone);
  const sharing = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "Patient"
    WHERE "id" <> ${patientId} AND regexp_replace("phone", '\\D', '', 'g') = ANY(${variants})`;
  return sharing.length ? null : { phone: { in: variants } };
}

/** Everything stored about a patient, for them to keep. */
export async function exportPatient(id: string) {
  return prisma.$transaction(async (tx) => {
    const patient = await tx.patient.findUnique({
      where: { id },
      include: {
        user: { select: { name: true, email: true, createdAt: true } },
        waitlist: { select: { specialty: true, until: true, createdAt: true } },
        notifications: { select: { message: true, status: true, createdAt: true } },
        appointments: {
          orderBy: { date: "asc" },
          include: {
            dentist: { select: { user: { select: { name: true } } } },
            service: { select: { name: true } },
            notifications: { select: { message: true, status: true, createdAt: true } },
          },
        },
      },
    });
    if (!patient) return null;
    const conversation = await ownConversation(tx, id, patient.phone);
    const messages = conversation
      ? await tx.assistantMessage.findMany({
          where: { conversation },
          orderBy: { createdAt: "asc" },
          select: { direction: true, text: true, createdAt: true },
        })
      : [];
    const { user, appointments, phone, dateOfBirth, medicalNotes } = patient;
    const { cep, logradouro, numero, complemento, bairro, cidade, uf } = patient;
    return {
      exportedAt: new Date().toISOString(),
      name: user.name,
      email: user.email,
      phone,
      dateOfBirth: dateFromDb(dateOfBirth),
      medicalNotes,
      address: { cep, logradouro, numero, complemento, bairro, cidade, uf },
      registeredAt: user.createdAt,
      privacyAcceptedAt: patient.privacyAcceptedAt,
      privacyVersion: patient.privacyVersion,
      privacyVia: patient.privacyVia,
      appointments: appointments.map((a) => ({
        date: dateFromDb(a.date),
        start: timeFromDb(a.startTime),
        end: timeFromDb(a.endTime),
        status: a.status,
        dentist: a.dentist.user.name,
        service: a.service?.name ?? null,
        notes: a.notes,
        attendanceConfirmedAt: a.attendanceConfirmedAt,
        arrivedAt: a.arrivedAt,
        calledAt: a.calledAt,
        messages: a.notifications,
      })),
      waitlist: patient.waitlist,
      otherMessages: patient.notifications,
      whatsappMessages: messages,
    };
  });
}

/**
 * Removes everything that identifies a patient. Their appointments stay, for
 * the clinic's history, attached to nobody in particular. Cannot be undone.
 */
export async function anonymizePatient(
  id: string,
  actorId: string
): Promise<"done" | "not-found" | "has-upcoming"> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Patient" WHERE "id" = ${id} FOR UPDATE`;
    const patient = await tx.patient.findUnique({ where: { id } });
    if (!patient || patient.anonymizedAt) return "not-found";
    const upcoming = await tx.appointment.count({
      where: {
        patientId: id,
        date: { gte: dateToDb(clinicToday()) },
        status: { in: ["REQUESTED", "SCHEDULED", "IN_PROGRESS"] },
      },
    });
    if (upcoming) return "has-upcoming";

    const conversation = await ownConversation(tx, id, patient.phone);
    if (conversation) await tx.assistantConversation.deleteMany({ where: conversation });
    await tx.waitlistEntry.deleteMany({ where: { patientId: id } });
    const theirs = { OR: [{ patientId: id }, { appointment: { patientId: id } }] };
    await tx.notification.updateMany({
      where: { ...theirs, status: "PENDING" },
      data: { status: "SKIPPED" },
    });
    await tx.notification.updateMany({
      where: theirs,
      data: { phone: null, message: "", lastError: null },
    });
    await tx.appointment.updateMany({ where: { patientId: id }, data: { notes: null } });
    await tx.patient.update({
      where: { id },
      data: {
        anonymizedAt: new Date(),
        phone: "",
        dateOfBirth: dateToDb("1900-01-01"),
        medicalNotes: null,
        cep: null,
        logradouro: null,
        numero: null,
        complemento: null,
        bairro: null,
        cidade: null,
        uf: null,
      },
    });
    await tx.user.update({
      where: { id: patient.userId },
      data: {
        name: "Paciente removido",
        email: null,
        password: null,
        active: false,
        verifyToken: null,
        verifyTokenExp: null,
        resetTokenHash: null,
        resetTokenExp: null,
        passwordChangedAt: new Date(),
      },
    });
    await audit(tx, actorId, "delete", "patient", id, { anonymized: true });
    return "done";
  });
}
