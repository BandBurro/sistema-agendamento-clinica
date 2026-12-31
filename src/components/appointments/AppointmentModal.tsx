"use client";

import { clinicToday } from "@/lib/clinic-time";
import { useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { utcDateToLocal, utcTimeToLocal } from "@/lib/time";
import { DatePicker } from "@/components/ui/DatePicker";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PatientRecord } from "@/components/ui/PatientRecord";
import { StatusBadge, StatusIcon } from "@/components/ui/StatusBadge";
import { nextStatuses } from "@/modules/appointments/next-statuses";
import { STATUS_LABELS, STATUS_STYLES } from "@/types";
import type { AppointmentWithRelations } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";
import { WaitlistToggle } from "./WaitlistToggle";

interface Props {
  appointment: AppointmentWithRelations;
  onClose: () => void;
  onUpdated: (updated: AppointmentWithRelations) => void;
  canChangeStatus: boolean;
  canReschedule: boolean;
}

function toTimeString(date: Date | string) {
  const d = utcTimeToLocal(date);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function toDateString(date: Date | string) {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function AppointmentModal({
  appointment,
  onClose,
  onUpdated,
  canChangeStatus,
  canReschedule,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState(toDateString(appointment.date));
  const [rescheduleStart, setRescheduleStart] = useState(toTimeString(appointment.startTime));
  const [rescheduleEnd, setRescheduleEnd] = useState(toTimeString(appointment.endTime));

  const validNext = nextStatuses(appointment);

  async function updateStatus(newStatus: AppointmentStatus) {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/appointments/${appointment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Erro ao atualizar status.");
        return;
      }
      const updated = await res.json();
      onUpdated(updated);
      onClose();
      toast.success(`Status atualizado: ${STATUS_LABELS[newStatus]}`);
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  async function handleReschedule(e: React.FormEvent) {
    e.preventDefault();
    if (!rescheduleDate || !rescheduleStart || !rescheduleEnd) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/appointments/${appointment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: rescheduleDate, startTime: rescheduleStart, endTime: rescheduleEnd }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Erro ao reagendar.");
        return;
      }
      const updated = await res.json();
      onUpdated(updated);
      onClose();
      toast.success("Agendamento reagendado com sucesso.");
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  const inputClass =
    "w-full px-3 py-2 border border-control rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-gray-50 hover:bg-white hover:border-gray-600 transition-all duration-150";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md gap-0 p-0 overflow-hidden bg-white" showCloseButton={false}>
        {/* Header */}
        <div className="flex items-start justify-between p-6 border-b border-gray-200">
          <div>
            <DialogTitle className="font-semibold text-gray-900 text-lg">
              Detalhes do Agendamento
            </DialogTitle>
            <DialogDescription className="text-sm text-gray-400 mt-0.5 first-letter:uppercase">
              {format(utcDateToLocal(appointment.date), "EEEE, d 'de' MMMM 'de' yyyy", { locale: ptBR })}
            </DialogDescription>
          </div>
          <button
            onClick={onClose}
            className="text-gray-300 hover:text-gray-600 hover:bg-gray-100 active:scale-95 w-8 h-8 flex items-center justify-center rounded-lg transition-all duration-150 text-xl leading-none"
          >
            ×
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Info grid */}
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div className="bg-gray-50 rounded-xl p-3">
              <p className="text-gray-400 text-xs mb-1">Paciente</p>
              <p className="font-semibold text-gray-900">{appointment.patient.user.name}</p>
              <PatientRecord patientId={appointment.patient.id} name={appointment.patient.user.name} />
            </div>
            <div className="bg-gray-50 rounded-xl p-3">
              <p className="text-gray-400 text-xs mb-1">Profissional</p>
              <p className="font-semibold text-gray-900">{appointment.dentist.user.name}</p>
              <p className="text-xs text-gray-500">{appointment.dentist.specialty}</p>
            </div>
            <div className="bg-gray-50 rounded-xl p-3">
              <p className="text-gray-400 text-xs mb-1">Horário</p>
              <p className="font-semibold text-gray-900">
                {format(utcTimeToLocal(appointment.startTime), "HH:mm")} –{" "}
                {format(utcTimeToLocal(appointment.endTime), "HH:mm")}
              </p>
            </div>
            <div className="bg-gray-50 rounded-xl p-3">
              <p className="text-gray-400 text-xs mb-1">Status</p>
              <StatusBadge status={appointment.status} />
            </div>
          </div>

          {appointment.notes && (
            <div className="text-sm">
              <p className="text-gray-400 text-xs mb-1.5">Observações</p>
              <p className="text-gray-700 bg-gray-50 rounded-xl p-3 text-sm">{appointment.notes}</p>
            </div>
          )}

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">{error}</p>
          )}

          {/* Status transitions */}
          {canChangeStatus && validNext.length > 0 && (
            <div>
              <p className="text-gray-400 text-xs mb-2.5">Atualizar Status</p>
              <div className="flex flex-wrap gap-2">
                {validNext.map((s) => (
                  <button
                    key={s}
                    onClick={() => updateStatus(s)}
                    disabled={loading}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border hover:brightness-95 disabled:opacity-50 ${STATUS_STYLES[s].soft}`}
                  >
                    <StatusIcon status={s} />
                    {STATUS_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Reschedule */}
          {canReschedule && (
            <div>
              <WaitlistToggle appointment={appointment} onUpdated={onUpdated} />
              {!showReschedule ? (
                <button
                  onClick={() => setShowReschedule(true)}
                  className="text-sm text-indigo-600 hover:text-indigo-800 font-medium hover:underline transition-colors"
                >
                  Reagendar
                </button>
              ) : (
                <form onSubmit={handleReschedule} className="space-y-3 bg-gray-50 rounded-2xl p-4 border border-gray-200">
                  <p className="text-gray-400 text-xs">Reagendar</p>
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Data</label>
                    <DatePicker value={rescheduleDate} onChange={setRescheduleDate} required minDate={clinicToday()} />
                  </div>
                  <div className="flex gap-3">
                    <div className="flex-1">
                      <label className="block text-xs text-gray-600 mb-1">Início</label>
                      <input type="time" value={rescheduleStart} onChange={(e) => setRescheduleStart(e.target.value)} required className={inputClass} />
                    </div>
                    <div className="flex-1">
                      <label className="block text-xs text-gray-600 mb-1">Fim</label>
                      <input type="time" value={rescheduleEnd} onChange={(e) => setRescheduleEnd(e.target.value)} required className={inputClass} />
                    </div>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowReschedule(false)}
                      className="flex-1 px-3 py-2 border border-gray-200 rounded-xl text-sm text-gray-700 hover:bg-gray-100 active:scale-[0.98] transition-all duration-150"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white text-sm font-medium py-2 rounded-lg transition-colors"
                    >
                      {loading ? "Salvando..." : "Confirmar"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
