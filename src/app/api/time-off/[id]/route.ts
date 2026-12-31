import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { dateFromDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const { id } = await params;
  const removed = await prisma.$transaction(async (tx) => {
    const timeOff = await tx.timeOff.findUnique({ where: { id } });
    if (!timeOff) return false;
    const { count } = await tx.timeOff.deleteMany({ where: { id } });
    if (!count) return false;
    // The row is gone, so the log is the only place that says which one it was
    await audit(tx, session!.user.id, "delete", "timeOff", id, {
      dentistId: timeOff.dentistId,
      startDate: dateFromDb(timeOff.startDate),
      endDate: dateFromDb(timeOff.endDate),
    });
    return true;
  });
  if (!removed) return NextResponse.json({ error: "Folga não encontrada." }, { status: 404 });
  return NextResponse.json({ ok: true });
}
