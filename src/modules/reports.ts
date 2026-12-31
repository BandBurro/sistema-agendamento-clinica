/** How appointments of a period turned out, for whoever runs the clinic. */
import type { AppointmentStatus } from "@/generated/prisma/client";
import { clinicToday, dateToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";

export interface Outcomes {
  total: number;
  completed: number;
  noShow: number;
  cancelled: number;
  /** Before today and still without an outcome: the other numbers miss these. */
  open: number;
  /** No-shows among the visits that had an outcome, 0 to 100. Null when none had. */
  noShowRate: number | null;
}

export interface Report {
  from: string;
  to: string;
  all: Outcomes;
  professionals: ({ id: string; name: string; specialty: string } & Outcomes)[];
  /** Patients who missed two or more, worst first. */
  absentees: { id: string; name: string; noShow: number }[];
}

type Row = { status: AppointmentStatus; past: boolean; count: number };

export function summarize(rows: Row[]): Outcomes {
  const count = (matches: (row: Row) => boolean) =>
    rows.filter(matches).reduce((sum, row) => sum + row.count, 0);
  const completed = count((r) => r.status === "COMPLETED");
  const noShow = count((r) => r.status === "NO_SHOW");
  return {
    total: count(() => true),
    completed,
    noShow,
    cancelled: count((r) => r.status === "CANCELLED"),
    open: count((r) => r.past && ["REQUESTED", "SCHEDULED", "IN_PROGRESS"].includes(r.status)),
    noShowRate: completed + noShow ? Math.round((100 * noShow) / (completed + noShow)) : null,
  };
}

/** Both dates included, "YYYY-MM-DD". */
export async function buildReport(from: string, to: string): Promise<Report> {
  const today = clinicToday();
  const period = { gte: dateToDb(from), lte: dateToDb(to) };
  const [groups, dentists, missed] = await Promise.all([
    prisma.appointment.groupBy({
      by: ["dentistId", "status", "date"],
      where: { date: period },
      _count: true,
    }),
    prisma.dentist.findMany({
      select: { id: true, specialty: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    prisma.appointment.groupBy({
      by: ["patientId"],
      // Someone whose data was removed is nobody in particular
      where: { date: period, status: "NO_SHOW", patient: { anonymizedAt: null } },
      _count: true,
      having: { patientId: { _count: { gte: 2 } } },
      orderBy: { _count: { patientId: "desc" } },
      take: 10,
    }),
  ]);
  const people = await prisma.patient.findMany({
    where: { id: { in: missed.map((m) => m.patientId) } },
    select: { id: true, user: { select: { name: true } } },
  });
  const names = new Map(people.map((p) => [p.id, p.user.name]));
  const rows = groups.map((g) => ({
    dentistId: g.dentistId,
    status: g.status,
    past: g.date < dateToDb(today),
    count: g._count,
  }));
  return {
    from,
    to,
    all: summarize(rows),
    professionals: dentists
      .map((d) => ({
        id: d.id,
        name: d.user.name,
        specialty: d.specialty,
        ...summarize(rows.filter((r) => r.dentistId === d.id)),
      }))
      .filter((p) => p.total > 0),
    absentees: missed.map((m) => ({
      id: m.patientId,
      name: names.get(m.patientId) ?? "",
      noShow: m._count,
    })),
  };
}

/** For a spreadsheet in Brazil: semicolons, and a mark that says it is UTF-8. */
export function toCsv({ all, professionals }: Report): string {
  // A name starting like a formula must stay text
  const cell = (value: string | number) =>
    `"${String(value)
      .replace(/^[=+\-@\t\r]/, "'$&")
      .replace(/"/g, '""')}"`;
  const line = (name: string, specialty: string, o: Outcomes) =>
    [name, specialty, o.total, o.completed, o.noShow, o.cancelled, o.open, o.noShowRate ?? ""]
      .map(cell)
      .join(";");
  return `\uFEFF${[
    [
      "Profissional",
      "Especialidade",
      "Agendamentos",
      "Concluídos",
      "Faltas",
      "Cancelados",
      "Sem desfecho",
      "Taxa de faltas (%)",
    ]
      .map(cell)
      .join(";"),
    ...professionals.map((p) => line(p.name, p.specialty, p)),
    line("Total", "", all),
  ].join("\r\n")}\r\n`;
}
