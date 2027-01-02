import { reportError } from "@/lib/report-error";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { dateToDb } from "@/lib/clinic-time";
import { toStoredPhone } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { acceptedNow } from "@/lib/privacy-notice";
import { firstIssue, patientSchema } from "@/lib/validations/clinic";
import { listPatients, seesMedicalNotes, visibleTo } from "@/modules/patients/list";

/**
 * One page of patients: `?q=` searches name, email and phone, `?page=` pages.
 * `?view=names` returns every id and name instead, for the booking form.
 */
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;

  const params = req.nextUrl.searchParams;
  if (params.get("view") === "names") {
    const names = await prisma.patient.findMany({
      where: visibleTo(session!.user),
      select: { id: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    });
    return NextResponse.json(names);
  }
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  return NextResponse.json(await listPatients(session!.user, params.get("q") ?? "", page));
}

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const parsed = patientSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { name, email, password, phone, dateOfBirth, privacyAccepted, ...details } = parsed.data;
  if (details.medicalNotes && !seesMedicalNotes(session!.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    if (email && (await prisma.user.findUnique({ where: { email } }))) {
      return NextResponse.json({ error: "Email já em uso." }, { status: 409 });
    }
    const hash = password ? await bcrypt.hash(password, 12) : null;
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          name,
          email,
          password: hash,
          role: "PATIENT",
          patient: {
            create: {
              phone: toStoredPhone(phone),
              dateOfBirth: dateToDb(dateOfBirth),
              ...details,
              ...(privacyAccepted && acceptedNow("STAFF")),
            },
          },
        },
        select: {
          id: true,
          name: true,
          email: true,
          patient: { select: { id: true, phone: true } },
        },
      });
      await audit(tx, session!.user.id, "create", "patient", created.patient!.id, {
        ...(privacyAccepted && { privacy: "accepted" }),
      });
      return created;
    });
    return NextResponse.json(user, { status: 201 });
  } catch (err) {
    reportError("patients POST", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
