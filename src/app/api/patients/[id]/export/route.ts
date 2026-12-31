import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { exportPatient } from "@/modules/patients/privacy";

/** Everything stored about a patient, as a file to hand to them. */
export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;
  const { id } = await params;
  const data = await exportPatient(id);
  if (!data) return NextResponse.json({ error: "Paciente não encontrado." }, { status: 404 });
  await audit(prisma, session!.user.id, "export", "patient", id);
  return NextResponse.json(data, {
    headers: { "Content-Disposition": 'attachment; filename="dados-do-paciente.json"' },
  });
}
