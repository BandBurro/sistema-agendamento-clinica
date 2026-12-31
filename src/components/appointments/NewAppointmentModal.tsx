"use client";

import { useState, useEffect } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DatePicker } from "@/components/ui/DatePicker";
import { clinicToday, fromMinutes, isNationalHoliday, toMinutes } from "@/lib/clinic-time";
import type { DentistWithUser } from "@/types";

interface Props {
  dentists: DentistWithUser[];
  prefill: {
    dentistId: string;
    date: string; // "yyyy-MM-dd"
    startTime: string; // "HH:mm"
    endTime: string; // "HH:mm"
  };
  onClose: () => void;
  onCreated: () => void;
}

export function NewAppointmentModal({ dentists, prefill, onClose, onCreated }: Props) {
  const [patients, setPatients] = useState<{ id: string; user: { name: string } }[]>([]);
  const [services, setServices] = useState<{ id: string; name: string; durationMinutes: number }[]>(
    []
  );
  const [serviceId, setServiceId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [dentistId, setDentistId] = useState(prefill.dentistId);
  const [date, setDate] = useState(prefill.date);
  const [startTime, setStartTime] = useState(prefill.startTime);
  const [endTime, setEndTime] = useState(prefill.endTime);
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/patients?view=names")
      .then((r) => (r.ok ? r.json() : []))
      .then(setPatients);
    fetch("/api/services")
      .then((r) => (r.ok ? r.json() : []))
      .then(setServices);
  }, []);

  /** The end follows the service's length whenever the start or the service changes. */
  function plan(start: string, id: string) {
    setStartTime(start);
    setServiceId(id);
    const service = services.find((s) => s.id === id);
    // Without a service the end stays, unless the start went past it
    if (!service && endTime > start) return;
    setEndTime(fromMinutes(Math.min(toMinutes(start) + (service?.durationMinutes ?? 60), 1439)));
  }

  const TIME_SLOTS = Array.from({ length: 21 }, (_, i) => {
    const hour = Math.floor(i / 2) + 8;
    const min = i % 2 === 0 ? "00" : "30";
    return `${String(hour).padStart(2, "0")}:${min}`;
  });
  // A time dragged on the calendar may fall between the listed ones
  const starts = [...new Set([...TIME_SLOTS.slice(0, -1), startTime])].sort();
  const ends = [...new Set([...TIME_SLOTS, endTime])].filter((t) => t > startTime).sort();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!patientId) { setError("Selecione um paciente."); return; }
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId, dentistId, date, startTime, endTime, notes, serviceId }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Erro ao criar agendamento.");
        return;
      }

      onCreated();
      onClose();
      window.dispatchEvent(new Event("appointment:created"));
      toast.success("Agendamento criado com sucesso.");
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md gap-0 p-0 overflow-hidden" showCloseButton={false}>
        <div className="flex items-start justify-between p-6 border-b border-gray-200">
          <div>
            <DialogTitle className="font-semibold text-gray-900 text-lg">Novo Agendamento</DialogTitle>
            <DialogDescription className="text-sm text-gray-500 mt-0.5">
              {format(new Date(date + "T12:00:00"), "d 'de' MMMM", { locale: ptBR })} · {startTime}–{endTime}
            </DialogDescription>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 hover:bg-gray-100 w-8 h-8 flex items-center justify-center rounded-lg transition-all text-xl leading-none">×</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Paciente</label>
            <select
              value={patientId}
              onChange={(e) => setPatientId(e.target.value)}
              required
              className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
            >
              <option value="">Selecione um paciente</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.user.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Profissional</label>
            <select
              value={dentistId}
              onChange={(e) => setDentistId(e.target.value)}
              required
              className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
            >
              {dentists.map((d) => (
                <option key={d.id} value={d.id}>{d.user.name} — {d.specialty}</option>
              ))}
            </select>
          </div>

          {services.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Serviço <span className="text-gray-400">(opcional)</span>
              </label>
              <select
                value={serviceId}
                onChange={(e) => plan(startTime, e.target.value)}
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                <option value="">Nenhum</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.durationMinutes} min)</option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Data</label>
            <DatePicker value={date} onChange={setDate} required minDate={clinicToday()} />
            {isNationalHoliday(date) && (
              <p className="text-xs text-amber-700 mt-1">Feriado nacional. Só agende se a clínica abrir.</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Início</label>
              <select
                value={startTime}
                onChange={(e) => plan(e.target.value, serviceId)}
                required
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                {starts.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Fim</label>
              <select
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                required
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                {ends.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Observações <span className="text-gray-400">(opcional)</span>
            </label>
            <textarea
              aria-describedby="notes-hint"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
            />
            <p id="notes-hint" className="text-xs text-gray-500 mt-1">
              Não aparece no portal do paciente, mas faz parte da cópia completa que ele pode pedir.
            </p>
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-medium py-2.5 rounded-lg text-sm transition-colors"
            >
              {loading ? "Criando..." : "Criar Agendamento"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
