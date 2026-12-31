import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { exportPatient } from "@/modules/patients/privacy";

/**
 * The signed-in patient's own data, as a file. What staff wrote about each
 * appointment is only in the copy the clinic hands over (/api/patients/[id]/export).
 */
export async function GET() {
  const { session, error } = await requireAuth(["PATIENT"]);
  if (error) return error;
  const patient = await prisma.patient.findUnique({ where: { userId: session!.user.id } });
  if (!patient) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const data = (await exportPatient(patient.id))!;
  const mine = {
    ...data,
    appointments: data.appointments.map(({ notes: _, ...appointment }) => appointment),
    notice:
      "As observações da equipe sobre as consultas não estão neste arquivo. Peça a cópia completa à recepção.",
  };
  return NextResponse.json(mine, {
    headers: { "Content-Disposition": 'attachment; filename="meus-dados.json"' },
  });
}
