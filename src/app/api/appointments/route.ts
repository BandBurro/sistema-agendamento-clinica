import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { APPOINTMENT_INCLUDE } from "@/modules/appointments/include";
import { dateToDb, timeToDb } from "@/lib/clinic-time";
import {
  assertNoClash,
  assertValidTime,
  BookingError,
  lockCalendar,
} from "@/modules/appointments/booking";
import { requireAuth } from "@/lib/auth-helpers";

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const dentistId = searchParams.get("dentistId");
  const date = searchParams.get("date"); // YYYY-MM-DD
  const month = searchParams.get("month"); // YYYY-MM
  const from = searchParams.get("from"); // YYYY-MM-DD
  const to = searchParams.get("to"); // YYYY-MM-DD
  const status = searchParams.get("status");

  const role = session!.user.role;
  const userId = session!.user.id;

  // Build where clause based on role
  const where: Record<string, unknown> = {};

  if (role === "DENTIST") {
    const dentist = await prisma.dentist.findUnique({ where: { userId } });
    if (!dentist) return NextResponse.json([], { status: 200 });
    where.dentistId = dentist.id;
  } else if (role === "PATIENT") {
    const patient = await prisma.patient.findUnique({ where: { userId } });
    if (!patient) return NextResponse.json([], { status: 200 });
    where.patientId = patient.id;
  } else if (dentistId) {
    where.dentistId = dentistId;
  }

  if (status) where.status = status;

  if (date) {
    const start = new Date(date);
    const end = new Date(date);
    end.setUTCDate(end.getUTCDate() + 1);
    where.date = { gte: start, lt: end };
  } else if (from || to) {
    where.date = {
      ...(from && { gte: new Date(from) }),
      ...(to && { lte: new Date(to) }),
    };
  } else if (month) {
    const [year, monthNum] = month.split("-").map(Number);
    const start = new Date(Date.UTC(year, monthNum - 1, 1));
    const end = new Date(Date.UTC(year, monthNum, 1));
    where.date = { gte: start, lt: end };
  }

  const appointments = await prisma.appointment.findMany({
    where,
    include: APPOINTMENT_INCLUDE,
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });

  return NextResponse.json(appointments);
}

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "PATIENT"]);
  if (error) return error;

  try {
    const body = await req.json();
    const { patientId, dentistId, date, startTime, endTime, notes, serviceId } = body;
    if (
      [patientId, dentistId].some((id) => typeof id !== "string") ||
      [notes, serviceId].some((v) => v != null && typeof v !== "string")
    ) {
      return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    }

    if (!patientId || !dentistId || !date || !startTime || !endTime) {
      return NextResponse.json({ error: "Campos obrigatórios ausentes." }, { status: 400 });
    }

    // Patients can only create appointments for themselves
    if (session!.user.role === "PATIENT") {
      const patient = await prisma.patient.findUnique({
        where: { userId: session!.user.id },
      });
      if (!patient || patient.id !== patientId) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const byPatient = session!.user.role === "PATIENT";
    const place = { patientId, dentistId, date, start: startTime, end: endTime };
    const appointment = await prisma.$transaction(async (tx) => {
      if (!(await lockCalendar(tx, dentistId, patientId))) {
        throw new BookingError("Dentista ou paciente não encontrado.", 404);
      }
      await assertValidTime(tx, place, byPatient);
      await assertNoClash(tx, place);
      if (serviceId && !(await tx.service.findFirst({ where: { id: serviceId, active: true } }))) {
        throw new BookingError("Serviço não encontrado.", 404);
      }
      const created = await tx.appointment.create({
        data: {
          patientId,
          dentistId,
          date: dateToDb(date),
          startTime: timeToDb(startTime),
          endTime: timeToDb(endTime),
          notes,
          serviceId: serviceId || null,
          status: "REQUESTED",
        },
        include: APPOINTMENT_INCLUDE,
      });
      await audit(tx, session!.user.id, "create", "appointment", created.id);
      return created;
    });

    return NextResponse.json(appointment, { status: 201 });
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[appointments POST]", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
