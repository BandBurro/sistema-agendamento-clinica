import { reportError } from "@/lib/report-error";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { firstIssue, updateUserSchema } from "@/lib/validations/clinic";
import { NEW_DENTIST } from "@/modules/appointments/rules";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const { id } = await params;
  const parsed = updateUserSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { name, role, active } = parsed.data;
  // Otherwise the last admin could lock everyone out
  if (id === session!.user.id && (role || active === false)) {
    return NextResponse.json(
      { error: "Você não pode mudar o seu próprio perfil ou acesso." },
      { status: 409 }
    );
  }

  try {
    const existing = await prisma.user.findUnique({
      where: { id },
      include: { patient: { select: { id: true } }, dentist: { select: { id: true } } },
    });
    if (!existing) return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });
    if (role === "PATIENT" && !existing.patient) {
      return NextResponse.json(
        { error: "Cadastre a pessoa na tela de Pacientes." },
        { status: 409 }
      );
    }

    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: {
          name,
          role,
          // An admin's decision ends any pending email confirmation
          ...(active !== undefined && { active, verifyToken: null, verifyTokenExp: null }),
          ...(role === "DENTIST" && !existing.dentist && { dentist: { create: NEW_DENTIST } }),
        },
        select: { id: true, name: true, email: true, role: true, active: true },
      });
      await audit(tx, session!.user.id, "update", "user", id, {
        ...(name && { name: "changed" }),
        ...(role && { role: [existing.role, role] }),
        ...(active !== undefined && { active }),
      });
      return updated;
    });
    return NextResponse.json(user);
  } catch (err) {
    reportError("users PATCH", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
