import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { clinicNow, dateFromDb, dateToDb } from "@/lib/clinic-time";
import { toStoredPhone } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { acceptedNow } from "@/lib/privacy-notice";
import { reportError } from "@/lib/report-error";
import { firstIssue, updatePatientSchema } from "@/lib/validations/clinic";
import { seesMedicalNotes, visibleTo } from "@/modules/patients/list";
import { anonymizePatient } from "@/modules/patients/privacy";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "Paciente não encontrado." }, { status: 404 });

/** One patient's record. Dentists reach only patients they have an appointment with. */
export async function GET(_: NextRequest, { params }: Context) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;
  const { id } = await params;
  const patient = await prisma.patient.findFirst({
    where: { id, ...visibleTo(session!.user) },
    include: { user: { omit: { password: false } } },
  });
  if (!patient) return notFound();
  const { user, phone, dateOfBirth, medicalNotes } = patient;
  const { cep, logradouro, numero, complemento, bairro, cidade, uf } = patient;
  return NextResponse.json({
    id,
    name: user.name,
    email: user.email,
    hasLogin: Boolean(user.password),
    phone,
    dateOfBirth: dateFromDb(dateOfBirth),
    ...(seesMedicalNotes(session!.user.role) && { medicalNotes }),
    ...{ cep, logradouro, numero, complemento, bairro, cidade, uf },
    privacy: patient.privacyAcceptedAt && {
      date: clinicNow(patient.privacyAcceptedAt).date,
      via: patient.privacyVia,
    },
  });
}

/** Changes the fields that were sent. Dentists change only the medical notes, the front desk all but them. */
export async function PATCH(req: NextRequest, { params }: Context) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = updatePatientSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  // The schema fills in what is missing with null, which must not erase it
  const sent = Object.fromEntries(
    Object.entries(parsed.data).filter(([key]) => Object.hasOwn(body, key))
  ) as Partial<typeof parsed.data>;
  const { role } = session!.user;
  const refused = Object.keys(sent).some((field) =>
    field === "medicalNotes" ? !seesMedicalNotes(role) : role === "DENTIST"
  );
  if (refused) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { name, email, phone, dateOfBirth, privacyAccepted, ...details } = sent;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const patient = await tx.patient.findFirst({
        where: { id, ...visibleTo(session!.user) },
        include: { user: { omit: { password: false } } },
      });
      if (!patient) return notFound();
      // Whoever controls the email can reset the password
      if (email !== undefined && email !== patient.user.email && patient.user.password) {
        return NextResponse.json(
          {
            error:
              "O paciente usa este email para entrar no portal, então ele não pode ser alterado aqui.",
          },
          { status: 409 }
        );
      }
      // What is already recorded stays as it was
      const accepts = privacyAccepted && !patient.privacyAcceptedAt;
      await tx.user.update({ where: { id: patient.userId }, data: { name, email } });
      await tx.patient.update({
        where: { id },
        data: {
          ...details,
          ...(phone && { phone: toStoredPhone(phone) }),
          ...(dateOfBirth && { dateOfBirth: dateToDb(dateOfBirth) }),
          ...(accepts && acceptedNow("STAFF")),
        },
      });
      await audit(tx, session!.user.id, "update", "patient", id, {
        fields: Object.keys(sent).filter((field) => field !== "privacyAccepted"),
        ...(accepts && { privacy: "accepted" }),
      });
      return null;
    });
    return result ?? NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return NextResponse.json({ error: "Email já em uso." }, { status: 409 });
    }
    reportError("patients PATCH", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}

/** Removes the patient's personal data for good. Past appointments stay, without a name. */
export async function DELETE(_: NextRequest, { params }: Context) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;
  const { id } = await params;
  const result = await anonymizePatient(id, session!.user.id);
  if (result === "not-found") return notFound();
  if (result === "has-upcoming") {
    return NextResponse.json(
      { error: "Cancele as próximas consultas deste paciente antes de excluir os dados." },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true });
}
