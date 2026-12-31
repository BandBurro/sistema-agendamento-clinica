"use client";

import { useState, useEffect } from "react";
import type { Slot } from "@/modules/assistant/contract";
import type { DentistWithUser } from "@/types";
import { SlotPicker } from "./SlotPicker";

interface Props {
  onCreated: () => void;
}

export function RequestAppointmentForm({ onCreated }: Props) {
  const [dentists, setDentists] = useState<DentistWithUser[]>([]);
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
          dentistId,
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
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">Dentista</label>
        <select
          value={dentistId}
          onChange={(e) => {
            setDentistId(e.target.value);
            setSlot(null);
          }}
          required
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
        >
          <option value="">Selecione um dentista</option>
          {dentists.map((d) => (
            <option key={d.id} value={d.id}>
              {d.user.name} — {d.specialty}
            </option>
          ))}
        </select>
      </div>

      {dentistId && <SlotPicker dentistId={dentistId} value={slot} onChange={setSlot} />}

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">
          Observações <span className="text-gray-400">(opcional)</span>
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Ex: Dor de dente, limpeza, etc."
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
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
