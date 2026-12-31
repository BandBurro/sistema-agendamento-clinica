import { NextResponse } from "next/server";
import { addDays, clinicToday, dateFromDb, dateToDb, mondayOf } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { FREES_TIME } from "@/types";
import { requireAuth } from "@/lib/auth-helpers";

export async function GET() {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;

  const today = clinicToday();
  const monday = mondayOf(today);
  const currentWeek = { gte: dateToDb(monday), lt: dateToDb(addDays(monday, 7)) };
  const previousWeek = { gte: dateToDb(addDays(monday, -7)), lt: dateToDb(monday) };
  // Today and the six days before it
  const last7Days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));

  // ── 1. Raw appointments for the last 7 days ──────────────────────────────
  const last7Appts = await prisma.appointment.findMany({
    where: {
      date: { gte: dateToDb(last7Days[0]), lte: dateToDb(today) },
    },
    select: { date: true, status: true, dentistId: true },
  });

  // ── 2. Volume by day (sparkline) ─────────────────────────────────────────
  const dayMap: Record<string, number> = Object.fromEntries(last7Days.map((d) => [d, 0]));
  for (const appt of last7Appts) dayMap[dateFromDb(appt.date)]++;
  const volumeByDay = Object.entries(dayMap).map(([date, count]) => ({
    date,
    count,
  }));

  // ── 3. Status breakdown (donut) — current week ───────────────────────────
  const currentWeekAppts = await prisma.appointment.findMany({
    where: {
      date: currentWeek,
    },
    select: { status: true },
  });

  const statusCount: Record<string, number> = {
    REQUESTED: 0,
    SCHEDULED: 0,
    IN_PROGRESS: 0,
    COMPLETED: 0,
    CANCELLED: 0,
    NO_SHOW: 0,
  };
  for (const a of currentWeekAppts) statusCount[a.status]++;
  const statusBreakdown = Object.entries(statusCount)
    .filter(([, v]) => v > 0)
    .map(([status, count]) => ({ status, count }));

  // ── 4. Per-dentist workload — current week ───────────────────────────────
  const dentistAppts = await prisma.appointment.findMany({
    where: {
      date: currentWeek,
      status: { notIn: FREES_TIME },
    },
    select: {
      dentistId: true,
      dentist: { include: { user: { select: { name: true } } } },
    },
  });

  const dentistMap: Record<string, { name: string; count: number }> = {};
  for (const a of dentistAppts) {
    const id = a.dentistId;
    if (!dentistMap[id]) {
      dentistMap[id] = { name: a.dentist.user.name, count: 0 };
    }
    dentistMap[id].count++;
  }
  const dentistWorkload = Object.values(dentistMap)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  // ── 5. Trend — current week vs prev week ────────────────────────────────
  const [currTotal, prevTotal] = await Promise.all([
    prisma.appointment.count({
      where: { date: currentWeek },
    }),
    prisma.appointment.count({
      where: { date: previousWeek },
    }),
  ]);

  const trendPct = prevTotal === 0 ? null : Math.round(((currTotal - prevTotal) / prevTotal) * 100);

  return NextResponse.json({
    volumeByDay,
    statusBreakdown,
    dentistWorkload,
    trend: { current: currTotal, previous: prevTotal, pct: trendPct },
  });
}
