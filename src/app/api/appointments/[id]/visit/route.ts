import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAppointment } from "@/lib/appointment-access";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/report-error";
import { BookingError } from "@/modules/appointments/booking";
import { APPOINTMENT_INCLUDE } from "@/modules/appointments/include";
import { changeVisit, VISIT_ACTIONS } from "@/modules/appointments/visit";

const schema = z.object({ action: z.enum(VISIT_ACTIONS) });

/** Reception checks patients in; reception or the professional calls them. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  const { action } = parsed.data;

  const appointment = await prisma.appointment.findUnique({
    where: { id },
    include: APPOINTMENT_INCLUDE,
  });
  if (!appointment) {
    return NextResponse.json({ error: "Agendamento não encontrado." }, { status: 404 });
  }
  if (
    !canAccessAppointment(session!.user, appointment) ||
    (session!.user.role === "DENTIST" && action !== "call")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    return NextResponse.json(await changeVisit(id, appointment, action, session!.user.id));
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    reportError("appointment visit", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
