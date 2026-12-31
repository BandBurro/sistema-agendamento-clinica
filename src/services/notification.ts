/**
 * WhatsApp messages to patients. A message is stored first, in the same
 * transaction as the change it is about, then sent. One that fails is retried,
 * and its row always says what really happened.
 */
import { reportError } from "@/lib/report-error";
import { phoneVariants } from "@/lib/phone";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import type { AppointmentStatus, Prisma } from "@/generated/prisma/client";
import { addDays, clinicNow, dateToDb, toInstant } from "@/lib/clinic-time";
import { CLINIC_NAME } from "@/lib/clinic";
import { prisma } from "@/lib/prisma";
import { utcDateToLocal, utcTimeToLocal } from "@/lib/time";
import type { AppointmentWithRelations } from "@/types";
import { STATUS_LABELS } from "@/types";

type Tx = Prisma.TransactionClient;

const MINUTE = 60_000;
const SEND_TIMEOUT_MS = 15_000;
/** While one worker sends a message, others leave it alone this long. */
const LEASE_MS = 2 * MINUTE;
const RETRY_AFTER_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE];
const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1;
/** News about an appointment is not worth sending later than this. */
const STATUS_EXPIRES_MS = 26 * 60 * MINUTE;

/** The Evolution instance messages are sent from and received on. */
export const evolutionInstance = () => process.env.EVOLUTION_INSTANCE || "clinica";

export const isWhatsAppConfigured = () =>
  Boolean(process.env.EVOLUTION_API_URL && process.env.EVOLUTION_API_KEY);

/** Sends a text and returns WhatsApp's message id, if it gave one. */
export async function sendWhatsApp(phone: string, message: string): Promise<string | null> {
  if (!isWhatsAppConfigured()) throw new Error("Evolution API is not configured");

  const instance = encodeURIComponent(evolutionInstance());
  const response = await fetch(`${process.env.EVOLUTION_API_URL}/message/sendText/${instance}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: process.env.EVOLUTION_API_KEY! },
    body: JSON.stringify({ number: phone, text: message }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Evolution API error: ${response.status} ${await response.text()}`);
  }
  const sent = await response.json().catch(() => null);
  return sent?.key?.id ?? null;
}

const formatDate = (date: Date) =>
  format(utcDateToLocal(date), "EEEE, d 'de' MMMM", { locale: ptBR });
const formatTime = (time: Date) => format(utcTimeToLocal(time), "HH:mm");

function statusMessage(appointment: AppointmentWithRelations): string {
  const { patient, dentist, status } = appointment;
  if (status === "SCHEDULED") {
    return (
      `✅ *Consulta Confirmada!*\n\n` +
      `Olá, ${patient.user.name}! Sua consulta foi agendada.\n\n` +
      `📅 *Data:* ${formatDate(appointment.date)}\n` +
      `🕐 *Horário:* ${formatTime(appointment.startTime)}\n` +
      `👤 *Profissional:* ${dentist.user.name}\n` +
      `🩺 *Especialidade:* ${dentist.specialty}\n\n` +
      `_Caso precise remarcar, entre em contato conosco._`
    );
  }
  return (
    `📋 *Atualização do Agendamento*\n\n` +
    `Olá, ${patient.user.name}!\n` +
    `O status do seu agendamento foi atualizado para: *${STATUS_LABELS[status as AppointmentStatus]}*.\n\n` +
    `_${CLINIC_NAME}_`
  );
}

/** Ends a reminder when the assistant can read the answer. */
export const ATTENDANCE_QUESTION =
  "Você vem? Responda *SIM* para confirmar, ou escreva para remarcar ou cancelar.";

/** While a person handles the conversation, or after PARAR, nobody reads an answer. */
async function withoutUnreadQuestion(phone: string, message: string, now: Date) {
  if (!message.endsWith(ATTENDANCE_QUESTION)) return message;
  const paused = await prisma.assistantConversation.count({
    where: { phone: { in: phoneVariants(phone) }, pausedUntil: { gt: now } },
  });
  return paused ? message.slice(0, -ATTENDANCE_QUESTION.length).trimEnd() : message;
}

const reminderMessage = (
  { patient, dentist, startTime }: AppointmentWithRelations,
  askAttendance: boolean
) =>
  `⏰ *Lembrete de Consulta*\n\n` +
  `Olá, ${patient.user.name}! Sua consulta é amanhã.\n\n` +
  `🕐 *Horário:* ${formatTime(startTime)}\n` +
  `👤 *Profissional:* ${dentist.user.name}\n\n` +
  (askAttendance
    ? ATTENDANCE_QUESTION
    : `_Não se esqueça! ${CLINIC_NAME}_`);

/** Drops messages that a change just made out of date. Returns how many. */
export async function dropWaitingNews(tx: Tx, appointmentId: string): Promise<number> {
  const { count } = await tx.notification.updateMany({
    where: { appointmentId, status: "PENDING" },
    data: { status: "SKIPPED", lastError: "Replaced by a later change" },
  });
  return count;
}

/**
 * Queues the news of an appointment that was just changed. Messages still
 * waiting would now tell the patient something out of date, so they are dropped.
 */
export async function queueAppointmentNews(
  tx: Tx,
  appointment: AppointmentWithRelations,
  { statusChanged }: { statusChanged: boolean }
): Promise<void> {
  const dropped = await dropWaitingNews(tx, appointment.id);
  if (!statusChanged && !dropped) return;
  await tx.notification.create({
    data: {
      appointmentId: appointment.id,
      phone: appointment.patient.phone,
      message: statusMessage(appointment),
      expiresAt: new Date(Date.now() + STATUS_EXPIRES_MS),
    },
  });
}

/**
 * Queues tomorrow's reminders. Safe to repeat: each appointment gets one per
 * day. `askAttendance` only where the assistant is there to read the answer.
 */
export async function queueReminders(
  now = new Date(),
  { askAttendance = false } = {}
): Promise<{ date: string; queued: number }> {
  const today = clinicNow(now).date;
  const date = addDays(today, 1);
  const appointments = await prisma.appointment.findMany({
    where: { status: "SCHEDULED", date: dateToDb(date) },
    include: {
      patient: { include: { user: { select: { id: true, name: true, email: true } } } },
      dentist: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  // While a person handles the conversation, or after PARAR, nobody reads the answer
  const paused = askAttendance
    ? await prisma.assistantConversation.findMany({
        where: { pausedUntil: { gt: now } },
        select: { phone: true },
      })
    : [];
  const unread = new Set(paused.flatMap((c) => phoneVariants(c.phone)));
  const canAnswer = (phone: string) =>
    askAttendance && !phoneVariants(phone).some((variant) => unread.has(variant));
  // "Amanhã" stops being true at the clinic's midnight
  const expiresAt = toInstant(date, "00:00");
  const { count } = await prisma.notification.createMany({
    data: appointments.map((a) => ({
      appointmentId: a.id,
      phone: a.patient.phone,
      message: reminderMessage(
        a as unknown as AppointmentWithRelations,
        canAnswer(a.patient.phone)
      ),
      dedupeKey: `reminder:${a.id}:${date}`,
      expiresAt,
    })),
    skipDuplicates: true,
  });
  return { date, queued: count };
}

export interface DeliveryReport {
  sent: number;
  /** Failed for now; will be tried again. */
  retrying: number;
  failed: number;
  skipped: number;
}

/** Sends every message that is due, oldest first. Safe to call concurrently. */
export async function deliverNotifications({
  now = () => new Date(),
  budgetMs = 45_000,
}: { now?: () => Date; budgetMs?: number } = {}): Promise<DeliveryReport> {
  const report: DeliveryReport = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  const stopAt = Date.now() + budgetMs;

  while (Date.now() < stopAt) {
    const next = await claimNext(now());
    if (!next) break;

    if (!next.phone || (next.expiresAt && next.expiresAt <= now()) || !isWhatsAppConfigured()) {
      const reason = !next.phone
        ? "No phone number"
        : isWhatsAppConfigured()
          ? "Too late to be useful"
          : "WhatsApp is not configured";
      await prisma.notification.update({
        where: { id: next.id },
        data: { status: "SKIPPED", lastError: next.lastError ?? reason },
      });
      report.skipped++;
      continue;
    }

    try {
      await sendWhatsApp(
        next.phone,
        await withoutUnreadQuestion(next.phone, next.message, now())
      );
    } catch (err) {
      const giveUp = next.attempts >= MAX_ATTEMPTS;
      reportError("whatsapp delivery", err, { id: next.id, attempt: next.attempts });
      await prisma.notification.updateMany({
        where: { id: next.id, status: "PENDING" },
        data: {
          status: giveUp ? "FAILED" : "PENDING",
          lastError: String(err).slice(0, 500),
          ...(!giveUp && {
            nextAttemptAt: new Date(now().getTime() + RETRY_AFTER_MS[next.attempts - 1]),
          }),
        },
      });
      report[giveUp ? "failed" : "retrying"]++;
      continue;
    }
    await prisma.notification.update({
      where: { id: next.id },
      data: { status: "SENT", sentAt: now(), lastError: null },
    });
    report.sent++;
  }
  return report;
}

/** Takes the oldest due message for this worker alone. */
async function claimNext(now: Date) {
  const [claimed] = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "Notification"
    SET "attempts" = "attempts" + 1, "nextAttemptAt" = ${new Date(now.getTime() + LEASE_MS)}
    WHERE "id" = (
      SELECT "id" FROM "Notification"
      WHERE "status" = 'PENDING' AND "nextAttemptAt" <= ${now}
      ORDER BY "nextAttemptAt" LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING "id"`;
  return claimed ? prisma.notification.findUnique({ where: { id: claimed.id } }) : null;
}
