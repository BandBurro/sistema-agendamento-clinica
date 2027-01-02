"use client";

import { useState, useEffect, useCallback } from "react";
import { CalendarDays } from "lucide-react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { SkeletonList } from "@/components/ui/Loading";
import { Expand, Reveal } from "@/components/ui/Motion";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { Slot } from "@/modules/assistant/contract";
import { SlotPicker } from "./SlotPicker";
import { RequestAppointmentForm } from "./RequestAppointmentForm";
import { STATUS_STYLES, type AppointmentWithRelations } from "@/types";
import { utcTimeToLocal, utcDateToLocal } from "@/lib/time";
import { CLINIC_WHATSAPP_URL } from "@/lib/clinic";
import { addDays, clinicNow, clinicToday, dateFromDb, timeFromDb } from "@/lib/clinic-time";

interface Props {
  patientName: string;
}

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

  const now = clinicNow(new Date());
  // One that is over may still be open, when staff did not close it
  const upcoming = appointments.filter(
    (a) =>
      ["REQUESTED", "SCHEDULED", "IN_PROGRESS"].includes(a.status) &&
      `${dateFromDb(new Date(a.date))} ${timeFromDb(new Date(a.endTime))}` >
        `${now.date} ${now.time}`
  );
  const past = appointments.filter((a) => !upcoming.includes(a));

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6 max-w-2xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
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
      <Expand open={showForm} gap={24}>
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
      </Expand>

      <Expand open={!!notice} gap={24}>
        <p
          role="status"
          className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2"
        >
          {notice}
        </p>
      </Expand>

      {loading ? (
        <SkeletonList rows={3} className="h-28" />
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
                <CalendarDays aria-hidden="true" className="w-8 h-8 mx-auto mb-3 text-gray-400" />
                <p className="text-sm font-medium text-gray-700">Nenhuma consulta agendada</p>
                <p className="text-xs text-gray-400 mt-1">Solicite um agendamento acima</p>
              </div>
            ) : (
              <div className="space-y-3">
                {upcoming.map((appt, i) => (
                  <AppointmentCard
                    key={appt.id}
                    index={i}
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
                {past.map((appt, i) => (
                  <AppointmentCard key={appt.id} index={i} appt={appt} muted />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-indigo-600">
        {CLINIC_WHATSAPP_URL && (
          <a href={CLINIC_WHATSAPP_URL} target="_blank" rel="noreferrer">
            Falar com a clínica no WhatsApp
          </a>
        )}
        <a href="/api/portal/data" download>
          Baixar meus dados
        </a>
      </div>
    </div>
  );
}

function AppointmentCard({
  appt,
  index,
  muted = false,
  onChanged,
}: {
  appt: AppointmentWithRelations;
  index: number;
  muted?: boolean;
  /** Given for appointments the patient may still change. */
  onChanged?: (message: string) => void;
}) {
  return (
    <Reveal index={index}>
      <div
        className={`lift bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden flex ${
          muted ? "opacity-60" : ""
        }`}
      >
        {/* Status accent */}
        <div className={`w-1.5 shrink-0 ${STATUS_STYLES[appt.status].solid}`} />

        <div className="px-4 py-4 flex-1 min-w-0">
          <div className="space-y-1 min-w-0">
            <StatusBadge status={appt.status} className="mb-1" />
            <p className="font-semibold text-gray-900 text-sm first-letter:uppercase">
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
              {appt.dentist.user.name} · {appt.dentist.specialty}
            </div>
            {onChanged && ["REQUESTED", "SCHEDULED"].includes(appt.status) && (
              <ChangeAppointment appt={appt} onChanged={onChanged} />
            )}
          </div>
        </div>
      </div>
    </Reveal>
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

  async function send(init: RequestInit, message: string, path = "") {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/portal/appointments/${appt.id}${path}`, init);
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
    // Asked when the reminder goes out: too early, an answer says little
    const isNear = dateFromDb(new Date(appt.date)) <= addDays(clinicToday(), 1);
    return (
      <div className="rise flex flex-wrap gap-x-4 pt-1">
        {appt.attendanceConfirmedAt ? (
          <p className="w-full text-sm text-green-700">Presença confirmada</p>
        ) : (
          appt.status === "SCHEDULED" &&
          isNear && (
            <button
              disabled={saving}
              onClick={() =>
                send({ method: "POST" }, "Presença confirmada. Até breve!", "/attendance")
              }
              className={`${link} text-green-700`}
            >
              Confirmar presença
            </button>
          )
        )}
        <button onClick={() => setMode("move")} className={`${link} text-indigo-600`}>
          Remarcar
        </button>
        <button onClick={() => setMode("cancel")} className={`${link} text-red-600`}>
          Cancelar consulta
        </button>
        <button
          disabled={saving}
          onClick={() =>
            send(
              { method: appt.waitlistEntry ? "DELETE" : "POST" },
              appt.waitlistEntry
                ? "Você saiu da lista. Sua consulta continua no mesmo horário."
                : "Combinado. Se surgir um horário antes, a clínica avisa você.",
              "/waitlist"
            )
          }
          className={`${link} text-gray-600`}
        >
          {appt.waitlistEntry ? "Não quero mais horário antes" : "Quero um horário antes"}
        </button>
        {error && <p className="w-full text-sm text-red-600">{error}</p>}
      </div>
    );
  }
  return (
    <div key={mode} className="rise pt-2 space-y-3">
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
