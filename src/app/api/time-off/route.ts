import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { clinicNow, dateToDb, timeToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { firstIssue, timeOffSchema } from "@/lib/validations/clinic";
import { toRange } from "@/modules/appointments/booking";
import { overlaps } from "@/modules/appointments/rules";

/** Time off that has not ended yet. Professionals see their own and the whole clinic's. */
export async function GET() {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST", "DENTIST"]);
  if (error) return error;
  return NextResponse.json(
    await prisma.timeOff.findMany({
      where: {
        endDate: { gte: dateToDb(clinicNow(new Date()).date) },
        ...(session!.user.role === "DENTIST" && {
          OR: [{ dentistId: null }, { dentist: { userId: session!.user.id } }],
        }),
      },
      include: { dentist: { select: { user: { select: { name: true } } } } },
      orderBy: { startDate: "asc" },
    })
  );
}

/** Blocks new bookings. Appointments already made stay, and are counted in the answer. */
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const parsed = timeOffSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { dentistId, startDate, endDate, startTime, endTime, reason } = parsed.data;
  if (dentistId && !(await prisma.dentist.findUnique({ where: { id: dentistId } }))) {
    return NextResponse.json({ error: "Profissional não encontrado." }, { status: 404 });
  }

  const dates = { gte: dateToDb(startDate), lte: dateToDb(endDate) };
  const result = await prisma.$transaction(async (tx) => {
    // Bookings lock the dentist too, so none can slip in uncounted
    await tx.$queryRaw`
      SELECT "id" FROM "Dentist" WHERE ${dentistId}::text IS NULL OR "id" = ${dentistId}
      ORDER BY "id" FOR UPDATE`;
    const created = await tx.timeOff.create({
      data: {
        dentistId,
        startDate: dates.gte,
        endDate: dates.lte,
        startTime: startTime && timeToDb(startTime),
        endTime: endTime && timeToDb(endTime),
        reason,
      },
    });
    await audit(tx, session!.user.id, "create", "timeOff", created.id, {
      dentistId,
      startDate,
      endDate,
    });
    const booked = await tx.appointment.findMany({
      where: {
        date: dates,
        status: { in: ["REQUESTED", "SCHEDULED"] },
        ...(dentistId && { dentistId }),
      },
      select: { startTime: true, endTime: true },
    });
    const off = startTime && endTime ? { start: startTime, end: endTime } : null;
    return { ...created, affected: booked.filter((a) => !off || overlaps(toRange(a), off)).length };
  });
  return NextResponse.json(result, { status: 201 });
}
