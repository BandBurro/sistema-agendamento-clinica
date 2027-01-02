import type { Prisma, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const PATIENTS_PER_PAGE = 50;

/** The patients this person may look up: professionals only those with an appointment with them. */
export const visibleTo = (user: { id: string; role: Role }): Prisma.PatientWhereInput => ({
  anonymizedAt: null,
  ...(user.role === "DENTIST" && { appointments: { some: { dentist: { userId: user.id } } } }),
});

/** Medical notes are for whoever treats the patient, and for admins. Not for the front desk. */
export const seesMedicalNotes = (role: Role) => role === "ADMIN" || role === "DENTIST";

/** One page of patients by name, without medical notes or addresses. */
export async function listPatients(user: { id: string; role: Role }, query = "", page = 1) {
  const q = query.trim();
  const digits = q.replace(/\D/g, "");
  const where: Prisma.PatientWhereInput = q
    ? {
        ...visibleTo(user),
        OR: [
          { user: { name: { contains: q, mode: "insensitive" } } },
          { user: { email: { contains: q, mode: "insensitive" } } },
          ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
        ],
      }
    : visibleTo(user);
  const [patients, total] = await Promise.all([
    prisma.patient.findMany({
      where,
      select: {
        id: true,
        phone: true,
        privacyAcceptedAt: true,
        user: { select: { id: true, name: true, email: true, active: true } },
        appointments: {
          ...(user.role === "DENTIST" && { where: { dentist: { userId: user.id } } }),
          orderBy: { date: "desc" },
          take: 1,
          select: { status: true, date: true },
        },
      },
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
      skip: (page - 1) * PATIENTS_PER_PAGE,
      take: PATIENTS_PER_PAGE,
    }),
    prisma.patient.count({ where }),
  ]);
  return { patients, total };
}
