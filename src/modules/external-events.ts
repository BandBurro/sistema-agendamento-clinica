/** Package B: what the customer's system says changed, turned into messages. */
import { addDays, toInstant } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import type { SchedulingEvent } from "@/modules/assistant/contract";
import { describeSlot } from "@/modules/assistant/tools";

const DAY_MS = 24 * 60 * 60_000;
const REMIND_AT = "08:00"; // the day before

function newsText({ type, appointment, previousStatus }: SchedulingEvent): string | null {
  const { patient, professional } = appointment;
  const what = describeSlot(appointment, professional.name);
  const hello = `Olá, ${patient.name}!`;
  switch (type) {
    case "appointment.requested":
      return previousStatus === "confirmed"
        ? `📋 ${hello} Sua consulta voltou a aguardar a confirmação da clínica: ${what}.`
        : `📋 ${hello} Recebemos seu pedido de consulta: ${what}. A clínica vai confirmar.`;
    case "appointment.confirmed":
      // Staff correcting a mistake, not news
      if (previousStatus === "in_progress") return null;
      return `✅ ${hello} Sua consulta está confirmada: ${what}.`;
    case "appointment.rescheduled":
      return `📋 ${hello} Sua consulta mudou para ${what}.${
        appointment.status === "pending" ? " A clínica vai confirmar." : ""
      }`;
    case "appointment.cancelled":
      return `📋 ${hello} Sua consulta foi cancelada: ${what}.`;
    case "appointment.completed":
      return null;
  }
}

/**
 * Queues the news and the reminder. Events may arrive twice or out of order:
 * only one newer than the last for its appointment has any effect. Returns
 * whether it did.
 */
export async function handleEvent(
  event: SchedulingEvent,
  { askAttendance = false, now = new Date() } = {}
): Promise<boolean> {
  const { appointment, id, actor } = event;
  const externalId = appointment.id;
  const at = new Date(event.occurredAt);
  return prisma.$transaction(async (tx) => {
    const newer = await tx.$executeRaw`
      INSERT INTO "ExternalAppointment" ("id", "lastEventId", "lastEventAt")
      VALUES (${externalId}, ${id}, ${at})
      ON CONFLICT ("id") DO UPDATE
      SET "lastEventId" = EXCLUDED."lastEventId", "lastEventAt" = EXCLUDED."lastEventAt"
      WHERE "ExternalAppointment"."lastEventAt" < EXCLUDED."lastEventAt"
        OR ("ExternalAppointment"."lastEventAt" = EXCLUDED."lastEventAt"
          AND "ExternalAppointment"."lastEventId" <> EXCLUDED."lastEventId")`;
    if (!newer) return false;

    // Anything still waiting describes the appointment as it was
    await tx.notification.updateMany({
      where: { externalId, status: "PENDING" },
      data: { status: "SKIPPED", lastError: "Replaced by a later change" },
    });
    const phone = appointment.patient.phone.slice(1);
    const text = newsText(event);
    // The assistant already told the patient in the conversation
    if (text && actor !== "assistant") {
      const expiresAt = new Date(now.getTime() + DAY_MS);
      await tx.notification.create({
        data: { externalId, phone, message: text, expiresAt },
      });
    }

    const starts = toInstant(appointment.date, appointment.start);
    const remindAt = toInstant(addDays(appointment.date, -1), REMIND_AT);
    if (appointment.status === "confirmed" && remindAt > now) {
      const ask = askAttendance && !appointment.attendanceConfirmed;
      await tx.notification.create({
        data: {
          externalId,
          phone,
          message:
            `⏰ Olá, ${appointment.patient.name}! Lembrete da sua consulta: ` +
            `${describeSlot(appointment, appointment.professional.name)}.` +
            (ask
              ? " Você vem? Responda *SIM* para confirmar, ou escreva para remarcar ou cancelar."
              : ""),
          nextAttemptAt: remindAt,
          expiresAt: starts,
        },
      });
    }
    return true;
  });
}
