import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const PATIENTS_PER_PAGE = 50;

/** One page of patients by name, without medical notes or addresses. */
export async function listPatients(query = "", page = 1) {
  const q = query.trim();
  const digits = q.replace(/\D/g, "");
  const where: Prisma.PatientWhereInput = q
    ? {
        anonymizedAt: null,
        OR: [
          { user: { name: { contains: q, mode: "insensitive" } } },
          { user: { email: { contains: q, mode: "insensitive" } } },
          ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
        ],
      }
    : { anonymizedAt: null };
  const [patients, total] = await Promise.all([
    prisma.patient.findMany({
      where,
      select: {
        id: true,
        phone: true,
        user: { select: { id: true, name: true, email: true, active: true } },
        appointments: { orderBy: { date: "desc" }, take: 1, select: { status: true, date: true } },
      },
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
      skip: (page - 1) * PATIENTS_PER_PAGE,
      take: PATIENTS_PER_PAGE,
    }),
    prisma.patient.count({ where }),
  ]);
  return { patients, total };
}
