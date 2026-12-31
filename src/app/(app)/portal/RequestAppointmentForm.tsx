"use client";

import { useState, useEffect } from "react";
import type { Slot } from "@/modules/assistant/contract";
import type { DentistWithUser } from "@/types";
import { sameSpecialty, uniqueSpecialties } from "@/lib/specialties";
import { Expand } from "@/components/ui/Motion";
import { SlotPicker } from "./SlotPicker";

interface Props {
  onCreated: () => void;
}

export function RequestAppointmentForm({ onCreated }: Props) {
  const [dentists, setDentists] = useState<DentistWithUser[]>([]);
  const [specialty, setSpecialty] = useState("");
  /** Empty for anyone in the specialty. */
  const [dentistId, setDentistId] = useState("");
  const [slot, setSlot] = useState<Slot | null>(null);
  // Sending the same request twice must not book twice
  const [requestId] = useState(() => crypto.randomUUID());
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/dentists")
      .then((r) => r.json())
      .then(setDentists);
  }, []);

  const specialties = uniqueSpecialties(dentists.map((d) => d.specialty));
  const specialists = dentists.filter((d) => sameSpecialty(d.specialty, specialty));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!slot) return setError("Escolha um horário.");
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/portal/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dentistId: slot.professionalId,
          date: slot.date,
          start: slot.start,
          end: slot.end,
          notes,
          requestId,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Erro ao solicitar agendamento.");
        return;
      }

      onCreated();
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <fieldset>
        <legend className="block text-sm font-medium text-gray-700 mb-1.5">
          Qual especialidade você procura?
        </legend>
        <div className="flex flex-wrap gap-2">
          {specialties.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === specialty}
              onClick={() => {
                setSpecialty(name);
                setDentistId("");
                setSlot(null);
              }}
              className={`px-3 py-2 rounded-lg border text-sm transition-colors ${
                name === specialty
                  ? "bg-indigo-600 border-indigo-600 text-white"
                  : "bg-white border-gray-300 text-gray-700 hover:bg-indigo-50"
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </fieldset>

      <Expand open={!!specialty} gap={16}>
        <div className="mb-4">
          <label htmlFor="professional" className="block text-sm font-medium text-gray-700 mb-1.5">
            Profissional
          </label>
          <select
            id="professional"
            value={dentistId}
            onChange={(e) => {
              setDentistId(e.target.value);
              setSlot(null);
            }}
            className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
          >
            {specialists.length > 1 && <option value="">Qualquer profissional</option>}
            {specialists.map((d) => (
              <option key={d.id} value={specialists.length > 1 ? d.id : ""}>
                {d.user.name}
              </option>
            ))}
          </select>
        </div>
        <SlotPicker
          dentistId={dentistId}
          specialty={specialty}
          names={
            !dentistId && specialists.length > 1
              ? new Map(specialists.map((d) => [d.id, d.user.name]))
              : undefined
          }
          value={slot}
          onChange={setSlot}
        />
      </Expand>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">
          Observações <span className="text-gray-400">(opcional)</span>
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Ex: Primeira consulta, retorno, exame"
          className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
        />
      </div>

      {error && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={loading || !slot}
        className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-medium py-2.5 rounded-lg text-sm transition-colors"
      >
        {loading ? "Enviando..." : "Solicitar Agendamento"}
      </button>
    </form>
  );
}
