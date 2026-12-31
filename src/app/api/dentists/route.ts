import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-helpers";

export async function GET() {
  const { session, error } = await requireAuth();
  if (error) return error;

  const staff = session!.user.role !== "PATIENT";
  const dentists = await prisma.dentist.findMany({
    // Patients choose among those they can book, and see no staff emails
    ...(!staff && { where: { user: { active: true } } }),
    include: { user: { select: { id: true, name: true, email: staff, active: true } } },
    orderBy: { user: { name: "asc" } },
  });

  return NextResponse.json(dentists);
}
