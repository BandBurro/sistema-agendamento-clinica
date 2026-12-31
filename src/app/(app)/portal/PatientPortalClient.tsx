"use client";

import { useState, useEffect, useCallback } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { Slot } from "@/modules/assistant/contract";
import { SlotPicker } from "./SlotPicker";
import { RequestAppointmentForm } from "./RequestAppointmentForm";
import type { AppointmentWithRelations } from "@/types";
import type { AppointmentStatus } from "@/generated/prisma/client";
import { utcTimeToLocal, utcDateToLocal } from "@/lib/time";

interface Props {
  patientName: string;
}

const STATUS_LEFT: Record<AppointmentStatus, string> = {
  REQUESTED: "bg-yellow-400",
  SCHEDULED: "bg-blue-500",
  IN_PROGRESS: "bg-purple-500",
  COMPLETED: "bg-green-500",
  CANCELLED: "bg-red-300",
};

export function PatientPortalClient({ patientName }: Props) {
  const [appointments, setAppointments] = useState<AppointmentWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [notice, setNotice] = useState("");

  const fetchAppointments = useCallback(async () => {
    setLoading(true);
    const res = await fetch("/api/appointments");
    if (res.ok) setAppointments(await res.json());
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchAppointments();
  }, [fetchAppointments]);

  const upcoming = appointments.filter((a) =>
    ["REQUESTED", "SCHEDULED", "IN_PROGRESS"].includes(a.status)
  );
  const past = appointments.filter((a) => ["COMPLETED", "CANCELLED"].includes(a.status));

  return (
    <div className="h-full overflow-y-auto px-6 py-6 space-y-6 max-w-2xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Olá, {patientName.split(" ")[0]}</h1>
          <p className="text-sm text-gray-500 mt-0.5">Seus agendamentos na clínica</p>
        </div>
        <button
          onClick={() => setShowForm((v) => !v)}
          className={`flex items-center gap-2 text-sm font-medium px-4 py-2 rounded-md transition-colors ${
            showForm
              ? "bg-gray-100 text-gray-700 hover:bg-gray-200"
              : "bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white"
          }`}
        >
          {showForm ? (
            <>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
              Cancelar
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 4v16m8-8H4"
                />
              </svg>
              Solicitar agendamento
            </>
          )}
        </button>
      </div>

      {/* Request form */}
      {showForm && (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          <h2 className="text-base font-semibold text-gray-900 mb-5">Nova solicitação</h2>
          <RequestAppointmentForm
            onCreated={() => {
              fetchAppointments();
              setShowForm(false);
              setNotice("Solicitação enviada. A clínica vai confirmar o horário.");
            }}
          />
        </div>
      )}

      {notice && (
        <p
          role="status"
          className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2"
        >
          {notice}
        </p>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="flex flex-col items-center gap-3 text-gray-400">
            <svg
              className="w-8 h-8 animate-spin"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span className="text-sm">Carregando...</span>
          </div>
        </div>
      ) : (
        <>
          {/* Upcoming */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <h2 className="text-sm font-semibold text-gray-700">Próximas consultas</h2>
              {upcoming.length > 0 && (
                <span className="text-xs font-medium bg-indigo-100 text-indigo-600 px-2 py-0.5 rounded-full">
                  {upcoming.length}
                </span>
              )}
            </div>

            {upcoming.length === 0 ? (
              <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-8 text-center">
                <div className="text-4xl mb-3">📅</div>
                <p className="text-sm font-medium text-gray-700">Nenhuma consulta agendada</p>
                <p className="text-xs text-gray-400 mt-1">Solicite um agendamento acima</p>
              </div>
            ) : (
              <div className="space-y-3">
                {upcoming.map((appt) => (
                  <AppointmentCard
                    key={appt.id}
                    appt={appt}
                    onChanged={(message) => {
                      setNotice(message);
                      fetchAppointments();
                    }}
                  />
                ))}
              </div>
            )}
          </section>

          {/* History */}
          {past.length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <h2 className="text-sm font-semibold text-gray-500">Histórico</h2>
                <span className="text-xs font-medium bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                  {past.length}
                </span>
              </div>
              <div className="space-y-3">
                {past.map((appt) => (
                  <AppointmentCard key={appt.id} appt={appt} muted />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      <a href="/api/portal/data" download className="inline-block text-sm text-indigo-600">
        Baixar meus dados
      </a>
    </div>
  );
}

function AppointmentCard({
  appt,
  muted = false,
  onChanged,
}: {
  appt: AppointmentWithRelations;
  muted?: boolean;
  /** Given for appointments the patient may still change. */
  onChanged?: (message: string) => void;
}) {
  return (
    <div
      className={`bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden flex transition-opacity ${
        muted ? "opacity-60" : ""
      }`}
    >
      {/* Status accent */}
      <div className={`w-1.5 shrink-0 ${STATUS_LEFT[appt.status]}`} />

      <div className="flex items-center justify-between gap-4 px-4 py-4 flex-1 min-w-0">
        <div className="space-y-1 min-w-0">
          <p className="font-semibold text-gray-900 text-sm capitalize">
            {format(utcDateToLocal(appt.date), "EEEE, d 'de' MMMM", { locale: ptBR })}
          </p>
          <div className="flex items-center gap-1.5 text-xs text-gray-500">
            <svg
              className="w-3.5 h-3.5 text-gray-300"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            {format(utcTimeToLocal(appt.startTime), "HH:mm")} –{" "}
            {format(utcTimeToLocal(appt.endTime), "HH:mm")}
            <span className="text-gray-200 mx-0.5">·</span>
            {appt.dentist.user.name}
          </div>
          {appt.notes && <p className="text-xs text-gray-400 truncate">{appt.notes}</p>}
          {onChanged && ["REQUESTED", "SCHEDULED"].includes(appt.status) && (
            <ChangeAppointment appt={appt} onChanged={onChanged} />
          )}
        </div>
        <StatusBadge status={appt.status} className="shrink-0" />
      </div>
    </div>
  );
}

/** Reschedule and cancel, each asking for confirmation in place. */
function ChangeAppointment({
  appt,
  onChanged,
}: {
  appt: AppointmentWithRelations;
  onChanged: (message: string) => void;
}) {
  const [mode, setMode] = useState<"idle" | "move" | "cancel">("idle");
  const [slot, setSlot] = useState<Slot | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function send(init: RequestInit, message: string) {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/portal/appointments/${appt.id}`, init);
      if (res.ok) return onChanged(message);
      setError((await res.json()).error ?? "Não foi possível salvar.");
    } catch {
      setError("Erro de conexão.");
    } finally {
      setSaving(false);
    }
  }

  const link = "text-sm font-medium py-1.5 disabled:opacity-50";
  if (mode === "idle") {
    return (
      <div className="flex gap-4 pt-1">
        <button onClick={() => setMode("move")} className={`${link} text-indigo-600`}>
          Remarcar
        </button>
        <button onClick={() => setMode("cancel")} className={`${link} text-red-600`}>
          Cancelar consulta
        </button>
      </div>
    );
  }
  return (
    <div className="pt-2 space-y-3">
      {mode === "move" ? (
        <>
          <SlotPicker dentistId={appt.dentistId} value={slot} onChange={setSlot} />
          <p className="text-xs text-gray-500">A clínica precisa aprovar o novo horário.</p>
        </>
      ) : (
        <p className="text-sm text-gray-700">Cancelar esta consulta? O horário será liberado.</p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-4">
        {mode === "move" ? (
          <button
            disabled={!slot || saving}
            onClick={() =>
              slot &&
              send(
                {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    dentistId: slot.professionalId,
                    date: slot.date,
                    start: slot.start,
                    end: slot.end,
                  }),
                },
                "Novo horário solicitado. A clínica vai confirmar."
              )
            }
            className={`${link} text-indigo-600`}
          >
            Confirmar novo horário
          </button>
        ) : (
          <button
            disabled={saving}
            onClick={() => send({ method: "DELETE" }, "Consulta cancelada.")}
            className={`${link} text-red-600`}
          >
            Sim, cancelar
          </button>
        )}
        <button
          onClick={() => setMode("idle")}
          disabled={saving}
          className={`${link} text-gray-600`}
        >
          Voltar
        </button>
      </div>
    </div>
  );
}
