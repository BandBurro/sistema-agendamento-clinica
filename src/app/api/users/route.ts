import { reportError } from "@/lib/report-error";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-helpers";
import bcrypt from "bcryptjs";
import { audit } from "@/lib/audit";
import { createStaffSchema, firstIssue } from "@/lib/validations/clinic";
import { seesPatientsAs, setSeesPatients } from "@/modules/professionals";

export async function GET() {
  const { error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      active: true,
      createdAt: true,
      dentist: { select: { seesPatients: true } },
    },
    orderBy: { name: "asc" },
  });

  return NextResponse.json(
    users.map(({ dentist, ...user }) => ({ ...user, seesPatients: dentist?.seesPatients ?? false }))
  );
}

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const parsed = createStaffSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { name, email, password, role } = parsed.data;
  const seesPatients = seesPatientsAs(role, parsed.data.seesPatients ?? false);

  try {
    if (await prisma.user.findUnique({ where: { email } })) {
      return NextResponse.json({ error: "Email já em uso." }, { status: 409 });
    }
    const hash = await bcrypt.hash(password, 12);
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          name,
          email,
          password: hash,
          role,
        },
        select: { id: true, name: true, email: true, role: true, active: true },
      });
      await audit(tx, session!.user.id, "create", "user", created.id, {
        role,
        ...(role === "ADMIN" && seesPatients && { seesPatients }),
      });
      if (seesPatients) await setSeesPatients(tx, created.id, true);
      return created;
    });
    return NextResponse.json(user, { status: 201 });
  } catch (err) {
    reportError("users POST", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
