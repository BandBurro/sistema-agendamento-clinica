import { reportError } from "@/lib/report-error";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { firstIssue, updateDentistSchema } from "@/lib/validations/clinic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const { id } = await params;
  const parsed = updateDentistSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }

  try {
    const dentist = await prisma.$transaction(async (tx) => {
      const updated = await tx.dentist.update({
        where: { id },
        data: parsed.data,
        include: { user: { select: { id: true, name: true, email: true } } },
      });
      await audit(tx, session!.user.id, "update", "dentist", id, parsed.data);
      return updated;
    });
    return NextResponse.json(dentist);
  } catch (err) {
    reportError("dentists PATCH", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
