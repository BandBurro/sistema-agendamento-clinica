import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const { id } = await params;
  const { count } = await prisma.timeOff.deleteMany({ where: { id } });
  if (!count) return NextResponse.json({ error: "Folga não encontrada." }, { status: 404 });
  await audit(prisma, session!.user.id, "delete", "timeOff", id);
  return NextResponse.json({ ok: true });
}
