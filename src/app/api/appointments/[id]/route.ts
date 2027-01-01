import { reportError } from "@/lib/report-error";
import { after, NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { APPOINTMENT_INCLUDE, forViewer } from "@/modules/appointments/include";
import { clinicNow, dateToDb, timeToDb } from "@/lib/clinic-time";
import {
  assertNoClash,
  assertValidTime,
  BookingError,
  lockCalendar,
  toPlacement,
} from "@/modules/appointments/booking";
import { requireAuth } from "@/lib/auth-helpers";
import { canAccessAppointment } from "@/lib/appointment-access";
import { deliverNotifications, dropWaitingNews, queueAppointmentNews } from "@/services/notification";
import type { AppointmentWithRelations } from "@/types";
import { FREES_TIME, VALID_TRANSITIONS } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  const appointment = await prisma.appointment.findUnique({
    where: { id },
    include: APPOINTMENT_INCLUDE,
  });

  if (!appointment) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canAccessAppointment(session!.user, appointment)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json(forViewer(session!.user.role, appointment));
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Patients change theirs through /api/portal/appointments
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;

  const { id } = await params;

  try {
    const body = await req.json();
    const { status, notes, date, startTime, endTime } = body;
    if (
      (status && !(status in VALID_TRANSITIONS)) ||
      (notes != null && typeof notes !== "string")
    ) {
      return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    }

    const existing = await prisma.appointment.findUnique({
      where: { id },
      include: APPOINTMENT_INCLUDE,
    });

    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!canAccessAppointment(session!.user, existing)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const role = session!.user.role;

    // Only admins and receptionists reschedule
    if (role === "DENTIST" && (date || startTime || endTime)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Validate status transition
    if (status && status !== existing.status) {
      const allowed = VALID_TRANSITIONS[existing.status as AppointmentStatus];
      if (!allowed.includes(status as AppointmentStatus)) {
        return NextResponse.json(
          { error: `Transição inválida: ${existing.status} → ${status}` },
          { status: 422 }
        );
      }

      // Dentists can only move to IN_PROGRESS / COMPLETED
      if (role === "DENTIST" && !["IN_PROGRESS", "COMPLETED"].includes(status)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await lockCalendar(tx, existing.dentistId, existing.patientId);
      const latest = await tx.appointment.findUniqueOrThrow({ where: { id } });
      if (latest.status !== existing.status) {
        throw new BookingError("O agendamento acabou de ser alterado. Atualize a página.", 409);
      }
      const current = toPlacement(latest);
      const place = {
        ...current,
        date: date || current.date,
        start: startTime || current.start,
        end: endTime || current.end,
      };
      const moved =
        place.date !== current.date || place.start !== current.start || place.end !== current.end;

      if (moved && existing.status === "NO_SHOW") {
        throw new BookingError("Para quem faltou, crie um novo agendamento.", 409);
      }
      if (status === "NO_SHOW" && existing.status !== "NO_SHOW") {
        const today = clinicNow(new Date());
        if (`${current.date} ${current.start}` > `${today.date} ${today.time}`) {
          throw new BookingError("Essa consulta ainda não começou.", 409);
        }
        if (latest.arrivedAt) throw new BookingError("Esse paciente já chegou à recepção.", 409);
      }

      if (moved) await assertValidTime(tx, place);
      // Moving, or bringing back one that gave up its time, needs the time to be free
      const returns = status && !FREES_TIME.includes(status) && FREES_TIME.includes(existing.status);
      if (moved || returns) {
        await assertNoClash(tx, place);
      } else if (existing.status === "REQUESTED" && status === "SCHEDULED") {
        await assertNoClash(tx, place, true);
      }

      const changed = await tx.appointment.update({
        where: { id },
        data: {
          ...(status && { status }),
          ...(moved && { attendanceConfirmedAt: null }),
          // A visit belongs to a confirmed time
          ...((moved || status === "REQUESTED") && { arrivedAt: null, calledAt: null }),
          ...(notes !== undefined && { notes }),
          ...(moved && {
            date: dateToDb(place.date),
            startTime: timeToDb(place.start),
            endTime: timeToDb(place.end),
          }),
        },
        include: APPOINTMENT_INCLUDE,
      });
      const statusChanged = changed.status !== existing.status;
      if (statusChanged && [existing.status, changed.status].includes("NO_SHOW")) {
        // A record for the clinic, not news for the patient
        await dropWaitingNews(tx, id);
      } else if (statusChanged || moved) {
        await queueAppointmentNews(tx, changed as unknown as AppointmentWithRelations, {
          statusChanged,
        });
      }
      await audit(tx, session!.user.id, "update", "appointment", id, {
        ...(statusChanged && { status: [existing.status, changed.status] }),
        ...(moved && {
          from: `${current.date} ${current.start}`,
          to: `${place.date} ${place.start}`,
        }),
        ...(notes !== undefined && { notes: "changed" }),
      });
      return changed;
    });

    // After the answer: a slow or failing WhatsApp never holds up the clinic
    after(() => deliverNotifications().catch((err) => reportError("notifications", err)));

    return NextResponse.json(updated);
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    reportError("appointments PATCH", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const { id } = await params;
  await prisma.$transaction(async (tx) => {
    const { patientId, dentistId, date } = await tx.appointment.delete({ where: { id } });
    await audit(tx, session!.user.id, "delete", "appointment", id, {
      patientId,
      dentistId,
      date: date.toISOString().slice(0, 10),
    });
  });
  return NextResponse.json({ ok: true });
}
