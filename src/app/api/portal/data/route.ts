import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { exportPatient } from "@/modules/patients/privacy";

/** The signed-in patient's own data, as a file. */
export async function GET() {
  const { session, error } = await requireAuth(["PATIENT"]);
  if (error) return error;
  const patient = await prisma.patient.findUnique({ where: { userId: session!.user.id } });
  if (!patient) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return NextResponse.json(await exportPatient(patient.id), {
    headers: { "Content-Disposition": 'attachment; filename="meus-dados.json"' },
  });
}
