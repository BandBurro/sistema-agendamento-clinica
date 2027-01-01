import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { addDays, clinicToday, dateToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { HAS_CALENDAR, ownFirst } from "@/modules/professionals";
import { DashboardClient } from "./DashboardClient";

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const role = session.user.role;
  const userId = session.user.id;

  let dentists: { id: string; userId: string; specialty: string; user: { name: string } }[] = [];
  if (role === "ADMIN" || role === "RECEPTIONIST") {
    dentists = ownFirst(
      await prisma.dentist.findMany({
        where: HAS_CALENDAR,
        include: { user: { select: { name: true } } },
        orderBy: { user: { name: "asc" } },
      }),
      userId
    );
  }

  // Build per-role where clause for stats
  const statsWhere: Record<string, unknown> = {};
  if (role === "DENTIST") {
    const dentist = await prisma.dentist.findUnique({ where: { userId } });
    if (dentist) statsWhere.dentistId = dentist.id;
  } else if (role === "PATIENT") {
    const patient = await prisma.patient.findUnique({ where: { userId } });
    if (patient) statsWhere.patientId = patient.id;
  }

  const today = clinicToday();
  const todayInDb = dateToDb(today);
  const weekEnd = dateToDb(addDays(today, 7));

  const [apptToday, apptWeek, apptPending, totalPatients] = await Promise.all([
    prisma.appointment.count({
      where: { ...statsWhere, date: todayInDb },
    }),
    prisma.appointment.count({
      where: { ...statsWhere, date: { gte: todayInDb, lt: weekEnd } },
    }),
    prisma.appointment.count({
      where: { ...statsWhere, status: "REQUESTED" },
    }),
    role === "ADMIN" || role === "RECEPTIONIST"
      ? prisma.patient.count({ where: { anonymizedAt: null } })
      : null,
  ]);

  return (
    <DashboardClient
      role={role}
      dentists={dentists}
      ownDentistId={dentists.find((d) => d.userId === userId)?.id}
      stats={{ apptToday, apptWeek, apptPending, totalPatients }}
    />
  );
}
