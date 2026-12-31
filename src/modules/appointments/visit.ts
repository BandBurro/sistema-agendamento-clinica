/** What happens at reception on the day: the patient arrives, waits and is called in. */
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { clinicToday, dateFromDb, dateToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { BookingError, lockCalendar } from "./booking";
import { APPOINTMENT_INCLUDE } from "./include";

export const VISIT_ACTIONS = ["arrive", "undo", "call"] as const;
export type VisitAction = (typeof VISIT_ACTIONS)[number];

/** Repeating "arrive" keeps the first time; repeating "call" calls again. */
export async function changeVisit(
  id: string,
  parties: { dentistId: string; patientId: string },
  action: VisitAction,
  actorId: string,
  now = new Date()
) {
  return prisma.$transaction(async (tx) => {
    await lockCalendar(tx, parties.dentistId, parties.patientId);
    const { date, status, arrivedAt } = await tx.appointment.findUniqueOrThrow({ where: { id } });
    if (dateFromDb(date) !== clinicToday()) {
      throw new BookingError("Só é possível receber pacientes com consulta hoje.", 409);
    }
    if (status === "REQUESTED") {
      throw new BookingError("Confirme o agendamento antes de receber o paciente.", 409);
    }
    if (status !== "SCHEDULED") {
      throw new BookingError("Este atendimento já começou ou foi encerrado.", 409);
    }
    if (action === "call" && !arrivedAt) {
      throw new BookingError("O paciente ainda não chegou.", 409);
    }
    const data: Prisma.AppointmentUpdateInput = {
      arrive: { arrivedAt: arrivedAt ?? now },
      undo: { arrivedAt: null, calledAt: null },
      call: { calledAt: now },
    }[action];
    const updated = await tx.appointment.update({
      where: { id },
      data,
      include: APPOINTMENT_INCLUDE,
    });
    await audit(tx, actorId, "update", "appointment", id, { visit: action });
    return updated;
  });
}

/** "Camila Ferreira" is called as "Camila F.": everyone in the waiting room reads it. */
export function calledName(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}

/** Today's latest calls, newest first, with nothing the waiting room should not see. */
export async function latestCalls(limit = 6) {
  const called = await prisma.appointment.findMany({
    where: {
      date: dateToDb(clinicToday()),
      calledAt: { not: null },
      status: { in: ["SCHEDULED", "IN_PROGRESS", "COMPLETED"] },
    },
    orderBy: { calledAt: "desc" },
    take: limit,
    select: {
      id: true,
      calledAt: true,
      patient: { select: { user: { select: { name: true } } } },
      dentist: { select: { room: true, user: { select: { name: true } } } },
    },
  });
  return called.map(({ id, calledAt, patient, dentist }) => ({
    id,
    calledAt: calledAt!.toISOString(),
    name: calledName(patient.user.name),
    professional: dentist.user.name,
    room: dentist.room,
  }));
}
export type Call = Awaited<ReturnType<typeof latestCalls>>[number];
