import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { dateToDb, timeToDb } from "@/lib/clinic-time";
import {
  assertNoClash,
  assertValidTime,
  BookingError,
  lockCalendar,
  toPlacement,
} from "@/modules/appointments/booking";
import { requireAuth } from "@/lib/auth-helpers";
import { canAccessAppointment } from "@/lib/appointment-access";
import {
  sendAppointmentConfirmation,
  sendStatusUpdate,
} from "@/services/notification";
import { VALID_TRANSITIONS } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";

const APPOINTMENT_INCLUDE = {
  patient: { include: { user: { select: { id: true, name: true, email: true } } } },
  dentist: { include: { user: { select: { id: true, name: true, email: true } } } },
};

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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
  return NextResponse.json(appointment);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Patients request appointments but never edit them
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;

  const { id } = await params;

  try {
    const body = await req.json();
    const { status, notes, date, startTime, endTime } = body;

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

      if (moved) await assertValidTime(tx, place, false);
      // Moving, or bringing back a cancelled appointment, needs the time to be free
      if (moved || (existing.status === "CANCELLED" && status === "REQUESTED")) {
        await assertNoClash(tx, place);
      } else if (existing.status === "REQUESTED" && status === "SCHEDULED") {
        await assertNoClash(tx, place, true);
      }

      return tx.appointment.update({
        where: { id },
        data: {
          ...(status && { status }),
          ...(notes !== undefined && { notes }),
          ...(moved && {
            date: dateToDb(place.date),
            startTime: timeToDb(place.start),
            endTime: timeToDb(place.end),
          }),
        },
        include: APPOINTMENT_INCLUDE,
      });
    });

    // Fire-and-forget notifications
    if (status && status !== existing.status) {
      const appt = updated as Parameters<typeof sendStatusUpdate>[0];
      if (status === "SCHEDULED") {
        sendAppointmentConfirmation(appt).catch(console.error);
      } else {
        sendStatusUpdate(appt, status as AppointmentStatus).catch(console.error);
      }
    }

    return NextResponse.json(updated);
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[appointments PATCH]", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const { id } = await params;
  await prisma.appointment.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
