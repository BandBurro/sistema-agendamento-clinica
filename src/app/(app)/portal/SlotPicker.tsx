"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { clinicToday } from "@/lib/clinic-time";
import { Skeleton } from "@/components/ui/Loading";
import type { Slot } from "@/modules/assistant/contract";

interface Props {
  dentistId?: string;
  /** Without a dentistId: anyone in this specialty. */
  specialty?: string;
  /** Names by professional id, shown when the times belong to several people. */
  names?: Map<string, string>;
  value: Slot | null;
  onChange: (slot: Slot | null) => void;
}

/** The next free times of one professional or a whole specialty, grouped by day. */
export function SlotPicker({ dentistId = "", specialty = "", names, value, onChange }: Props) {
  const [from, setFrom] = useState(clinicToday);
  const [answer, setAnswer] = useState<{ query: string; slots: Slot[] | null } | null>(null);
  const query = new URLSearchParams({ dentistId, specialty, from }).toString();

  useEffect(() => {
    let current = true;
    fetch(`/api/portal/slots?${query}`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((slots) => current && setAnswer({ query, slots }));
    return () => {
      current = false;
    };
  }, [query]);

  const loading = answer?.query !== query;
  const days = new Map<string, Slot[]>();
  for (const slot of (!loading && answer?.slots) || []) {
    days.set(slot.date, [...(days.get(slot.date) ?? []), slot]);
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="slots-from" className="block text-sm font-medium text-gray-700 mb-1.5">
          A partir de
        </label>
        <input
          id="slots-from"
          type="date"
          value={from}
          min={clinicToday()}
          onChange={(e) => {
            setFrom(e.target.value || clinicToday());
            onChange(null);
          }}
          className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </div>

      <div aria-live="polite" className="max-h-72 overflow-y-auto space-y-3">
        {loading ? (
          <>
            <p className="text-sm text-gray-500">Buscando horários livres...</p>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-10 w-16" />
              ))}
            </div>
          </>
        ) : !answer?.slots ? (
          <p className="text-sm text-red-600">Não foi possível buscar os horários.</p>
        ) : days.size === 0 ? (
          <p className="text-sm text-gray-500">
            Nenhum horário livre nos 30 dias a partir dessa data.
          </p>
        ) : (
          [...days].map(([date, slots], i) => (
            <fieldset key={date} className="rise" style={{ "--i": i * 2 } as React.CSSProperties}>
              <legend className="text-sm font-medium text-gray-700 mb-1.5 first-letter:uppercase">
                {format(new Date(`${date}T00:00`), "EEEE, d 'de' MMMM", { locale: ptBR })}
              </legend>
              <div className="flex flex-wrap gap-2">
                {slots.map((slot) => {
                  const chosen =
                    value?.date === slot.date &&
                    value.start === slot.start &&
                    value.professionalId === slot.professionalId;
                  return (
                    <button
                      key={`${slot.start} ${slot.professionalId}`}
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => onChange(slot)}
                      className={`px-3 py-2 rounded-lg border text-sm tabular-nums transition-colors ${
                        chosen
                          ? "bg-indigo-600 border-indigo-600 text-white"
                          : "bg-white border-gray-300 text-gray-700 hover:bg-indigo-50"
                      }`}
                    >
                      {slot.start}
                      {names && (
                        <span className="block text-xs opacity-80">
                          {names.get(slot.professionalId)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ))
        )}
      </div>
    </div>
  );
}
