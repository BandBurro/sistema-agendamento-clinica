import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";

/** Stops offering a service. Appointments that had it keep it. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const { id } = await params;
  const { count } = await prisma.service.updateMany({ where: { id }, data: { active: false } });
  if (!count) return NextResponse.json({ error: "Serviço não encontrado." }, { status: 404 });
  await audit(prisma, session!.user.id, "delete", "service", id);
  return NextResponse.json({ ok: true });
}
