"use client";

import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { SkeletonList } from "@/components/ui/Loading";
import { CountUp, Reveal } from "@/components/ui/Motion";
import { errorMessage } from "@/lib/api-error";
import { addDays, clinicToday } from "@/lib/clinic-time";
import type { Outcomes, Report } from "@/modules/reports";

const PERIODS = { 7: "7 dias", 30: "30 dias", 90: "90 dias" };
const INPUT =
  "px-3 py-2 border border-control rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500";

const rate = (o: Outcomes) => (o.noShowRate === null ? "—" : `${o.noShowRate}%`);

export function ReportsClient() {
  const [to, setTo] = useState(clinicToday);
  const [from, setFrom] = useState(() => addDays(clinicToday(), -29));
  const [answer, setAnswer] = useState<{ query: string; report?: Report; error?: string }>();
  const query = new URLSearchParams({ from, to }).toString();

  useEffect(() => {
    let current = true;
    fetch(`/api/reports?${query}`)
      .then(async (res) =>
        res.ok
          ? { report: await res.json() }
          : { error: await errorMessage(res, "Não foi possível montar o relatório.") }
      )
      .catch(() => ({ error: "Erro de conexão." }))
      .then((result) => current && setAnswer({ query, ...result }));
    return () => {
      current = false;
    };
  }, [query]);

  const report = answer?.report;
  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Relatórios</h1>
        <div className="flex flex-wrap items-end gap-2">
          {Object.entries(PERIODS).map(([days, label]) => {
            const start = addDays(clinicToday(), 1 - Number(days));
            const chosen = from === start && to === clinicToday();
            return (
              <button
                key={days}
                aria-pressed={chosen}
                onClick={() => {
                  setFrom(start);
                  setTo(clinicToday());
                }}
                className={`px-3 py-2 rounded-lg border text-sm font-medium ${
                  chosen
                    ? "bg-indigo-600 border-indigo-600 text-white"
                    : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
                }`}
              >
                {label}
              </button>
            );
          })}
          <label className="text-xs text-gray-500">
            <span className="block mb-1">De</span>
            <input
              type="date"
              value={from}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
              className={INPUT}
            />
          </label>
          <label className="text-xs text-gray-500">
            <span className="block mb-1">Até</span>
            <input
              type="date"
              value={to}
              onChange={(e) => e.target.value && setTo(e.target.value)}
              className={INPUT}
            />
          </label>
          <a
            href={`/api/reports?${query}&format=csv`}
            download
            className="inline-flex items-center gap-2 px-3 py-2 border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-sm font-medium text-gray-700"
          >
            <Download aria-hidden="true" className="w-4 h-4" />
            Baixar planilha
          </a>
        </div>
      </div>

      {answer?.error ? (
        <p role="alert" className="text-sm text-red-600">
          {answer.error}
        </p>
      ) : !report ? (
        <SkeletonList className="h-20" />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ["Agendamentos", report.all.total],
              ["Concluídos", report.all.completed],
              ["Faltas", report.all.noShow],
              ["Cancelados", report.all.cancelled],
            ].map(([label, value]) => (
              <div key={label} className="bg-white rounded-xl border border-gray-200 p-4">
                <p className="text-xs text-gray-500">{label}</p>
                <p className="text-2xl font-bold text-gray-900 tabular-nums mt-1">
                  <CountUp value={value as number} />
                </p>
                {label === "Faltas" && report.all.noShowRate !== null && (
                  <p className="text-xs text-gray-500 mt-1">
                    {rate(report.all)} das consultas com desfecho
                  </p>
                )}
              </div>
            ))}
          </div>

          {report.all.open > 0 && (
            <p className="rise text-sm text-requested-ink bg-requested-tint rounded-lg px-4 py-3">
              {report.all.open === 1
                ? "1 consulta passada está sem desfecho."
                : `${report.all.open} consultas passadas estão sem desfecho.`}{" "}
              Marque como concluída, cancelada ou falta no{" "}
              <a href="/kanban" className="font-medium underline">
                Kanban
              </a>{" "}
              para os números ficarem certos.
            </p>
          )}

          <section className="rise bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <h2 className="px-4 py-3 border-b border-gray-200 text-sm font-semibold text-gray-900">
              Por profissional
            </h2>
            {report.professionals.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-gray-500">
                Nenhum agendamento nesse período.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm whitespace-nowrap">
                  <thead>
                    <tr className="border-b border-gray-200 text-xs text-gray-500">
                      <th className="text-left font-medium px-4 py-3">Profissional</th>
                      {[
                        "Agendamentos",
                        "Concluídos",
                        "Faltas",
                        "Cancelados",
                        "Sem desfecho",
                        "Taxa de faltas",
                      ].map((h) => (
                        <th key={h} className="text-right font-medium px-4 py-3">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.professionals.map((p, i) => (
                      <Reveal
                        as="tr"
                        key={p.id}
                        index={i}
                        className="border-b border-gray-100 last:border-0"
                      >
                        <td className="px-4 py-3">
                          <span className="font-medium text-gray-900">{p.name}</span>
                          <span className="block text-xs text-gray-500">{p.specialty}</span>
                        </td>
                        {[p.total, p.completed, p.noShow, p.cancelled, p.open, rate(p)].map(
                          (value, column) => (
                            <td
                              key={column}
                              className="px-4 py-3 text-right tabular-nums text-gray-700"
                            >
                              {value}
                            </td>
                          )
                        )}
                      </Reveal>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {report.absentees.length > 0 && (
            <section className="rise bg-white rounded-2xl border border-gray-200 overflow-hidden">
              <h2 className="px-4 py-3 border-b border-gray-200 text-sm font-semibold text-gray-900">
                Pacientes com mais de uma falta
              </h2>
              <ul className="divide-y divide-gray-100">
                {report.absentees.map((a) => (
                  <li key={a.id} className="flex justify-between px-4 py-3 text-sm">
                    <span className="text-gray-900">{a.name}</span>
                    <span className="text-gray-500 tabular-nums">{a.noShow} faltas</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
