"use client";

import { useEffect, useState } from "react";
import { SkeletonList } from "@/components/ui/Loading";
import { Reveal } from "@/components/ui/Motion";
import { errorMessage } from "@/lib/api-error";
import type { History } from "@/modules/history";

const PAGE_BUTTON =
  "px-3 py-2 border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-sm font-medium text-gray-700 disabled:opacity-40";

export function HistoryClient({ entities }: { entities: Record<string, string> }) {
  const [entity, setEntity] = useState("");
  const [page, setPage] = useState(1);
  const [answer, setAnswer] = useState<{ query: string; data?: History; error?: string }>();
  const query = new URLSearchParams({ entity, page: String(page) }).toString();

  useEffect(() => {
    let current = true;
    fetch(`/api/history?${query}`)
      .then(async (res) =>
        res.ok
          ? { data: await res.json() }
          : { error: await errorMessage(res, "Não foi possível carregar o histórico.") }
      )
      .catch(() => ({ error: "Erro de conexão." }))
      .then((result) => current && setAnswer({ query, ...result }));
    return () => {
      current = false;
    };
  }, [query]);

  const data = answer?.query === query ? answer.data : undefined;
  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Histórico</h1>
          <p className="text-sm text-gray-500 mt-0.5">Quem alterou o quê, e quando</p>
        </div>
        <label className="text-xs text-gray-500">
          <span className="block mb-1">Mostrar</span>
          <select
            value={entity}
            onChange={(e) => {
              setEntity(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 border border-control rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="">Tudo</option>
            {Object.entries(entities).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {answer?.query === query && answer.error ? (
        <p role="alert" className="text-sm text-red-600">
          {answer.error}
        </p>
      ) : !data ? (
        <SkeletonList className="h-14" />
      ) : data.entries.length === 0 ? (
        <p className="bg-white rounded-2xl border border-gray-200 px-6 py-12 text-center text-sm text-gray-500">
          Nenhuma alteração registrada.
        </p>
      ) : (
        <ul className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100">
          {data.entries.map((entry, i) => (
            <Reveal
              as="li"
              key={entry.id}
              index={i}
              className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 sm:px-6 py-3 text-sm"
            >
              <span className="w-32 shrink-0 text-xs text-gray-500 tabular-nums">
                {entry.date.split("-").reverse().join("/")} {entry.time}
              </span>
              <span className="flex-1 min-w-56">
                <span className="text-gray-900">
                  <span className="font-medium">{entry.actor}</span> · {entry.action} ·{" "}
                  {entry.entity}
                  {entry.subject && ` (${entry.subject})`}
                </span>
                {entry.details && (
                  <span className="block text-xs text-gray-500 mt-0.5">{entry.details}</span>
                )}
              </span>
            </Reveal>
          ))}
        </ul>
      )}

      {(page > 1 || data?.more) && (
        <div className="flex justify-between">
          <button disabled={page === 1} onClick={() => setPage(page - 1)} className={PAGE_BUTTON}>
            Mais recentes
          </button>
          <button disabled={!data?.more} onClick={() => setPage(page + 1)} className={PAGE_BUTTON}>
            Mais antigas
          </button>
        </div>
      )}
    </div>
  );
}
