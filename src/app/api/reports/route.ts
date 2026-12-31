import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { addDays, clinicToday } from "@/lib/clinic-time";
import { isDate } from "@/modules/appointments/rules";
import { buildReport, toCsv } from "@/modules/reports";

/** `?from=&to=` (the last 30 days by default), and `&format=csv` for a spreadsheet. */
export async function GET(req: NextRequest) {
  const { error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const to = params.get("to") || clinicToday();
  if (!isDate(to)) return NextResponse.json({ error: "Data inválida." }, { status: 400 });
  const from = params.get("from") || addDays(to, -29);
  if (!isDate(from) || from > to) {
    return NextResponse.json({ error: "Período inválido." }, { status: 400 });
  }
  if (addDays(from, 366) < to) {
    return NextResponse.json({ error: "Escolha um período de até um ano." }, { status: 400 });
  }

  const report = await buildReport(from, to);
  if (params.get("format") !== "csv") return NextResponse.json(report);
  return new NextResponse(toCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="relatorio-${from}-a-${to}.csv"`,
    },
  });
}
