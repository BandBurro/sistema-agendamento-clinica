"use client";

import { MonitorPlay } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { SkeletonList } from "@/components/ui/Loading";
import { CountUp, Reveal } from "@/components/ui/Motion";
import { PatientRecord } from "@/components/ui/PatientRecord";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { Role } from "@/generated/prisma/client";
import { errorMessage } from "@/lib/api-error";
import { clinicNow, clinicToday, timeFromDb } from "@/lib/clinic-time";
import type { VisitAction } from "@/modules/appointments/visit";
import type { AppointmentWithRelations } from "@/types";

const REFRESH_MS = 10_000;

const starts = (a: AppointmentWithRelations) => timeFromDb(new Date(a.startTime));
const clockOf = (instant: Date | string) => clinicNow(new Date(instant)).time;
const minutesSince = (instant: Date | string) =>
  Math.max(0, Math.floor((Date.now() - new Date(instant).getTime()) / 60_000));

/** Everyone expected today: who is still to come, who waits for whom, who is being seen. */
export function FrontDeskClient({ role, userId }: { role: Role; userId: string }) {
  const [appointments, setAppointments] = useState<AppointmentWithRelations[] | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const isReception = role !== "DENTIST";

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/appointments?date=${clinicToday()}`).catch(() => null);
    if (res?.ok) setAppointments(await res.json());
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("appointment:created", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("appointment:created", refresh);
    };
  }, [refresh]);

  async function send(id: string, path: string, method: string, body: object) {
    setSaving(id);
    const res = await fetch(`/api/appointments/${id}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res?.ok) {
      toast.error(res ? await errorMessage(res, "Não foi possível salvar.") : "Erro de conexão.");
    }
    await refresh();
    setSaving(null);
    return Boolean(res?.ok);
  }
  const visit = (a: AppointmentWithRelations, action: VisitAction) =>
    send(a.id, "/visit", "POST", { action });
  const move = (a: AppointmentWithRelations, status: string) => send(a.id, "", "PATCH", { status });

  /** Off the list at a tap, so there must be a way back for a wrong one. */
  async function markMissed(a: AppointmentWithRelations) {
    if (!(await move(a, "NO_SHOW"))) return;
    toast.success(`Falta de ${a.patient.user.name} registrada.`, {
      duration: 10_000,
      action: { label: "Desfazer", onClick: () => move(a, "SCHEDULED") },
    });
  }

  const all = appointments ?? [];
  const expected = all.filter((a) => a.status === "SCHEDULED" && !a.arrivedAt);
  const waiting = all.filter((a) => a.status === "SCHEDULED" && a.arrivedAt);
  const seeing = all.filter((a) => a.status === "IN_PROGRESS");
  const requests = all.filter((a) => a.status === "REQUESTED").length;
  const isMine = (a: AppointmentWithRelations) => a.dentist.user.id === userId;
  /** Waiting patients by professional, one's own first, each list in the order of their times. */
  const queues = [...new Set(waiting.map((a) => a.dentistId))]
    .map((id) => waiting.filter((a) => a.dentistId === id))
    .sort((a, b) => Number(isMine(b[0])) - Number(isMine(a[0])));

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Fila do dia</h1>
        {isReception && (
          <a
            href="/call-screen"
            target="_blank"
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-sm font-medium text-gray-700"
          >
            <MonitorPlay aria-hidden="true" className="w-4 h-4" />
            Abrir painel de chamada
          </a>
        )}
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          ["A chegar", expected.length],
          ["Esperando", waiting.length],
          ["Em atendimento", seeing.length],
        ].map(([label, value]) => (
          <div key={label} className="bg-white rounded-xl border border-gray-200 p-4 text-center">
            <p className="text-2xl font-bold text-gray-900 tabular-nums">
              <CountUp value={value as number} />
            </p>
            <p className="text-xs text-gray-500 mt-0.5">{label}</p>
          </div>
        ))}
      </div>

      {!appointments ? (
        <SkeletonList />
      ) : (
        <div className="grid lg:grid-cols-2 gap-6 items-start">
          <Section title="Esperando" empty="Ninguém na sala de espera.">
            {queues.map((queue) => (
              <div key={queue[0].dentistId}>
                <p className="px-4 pt-3 pb-1 text-xs font-semibold text-gray-500">
                  {queue[0].dentist.user.name}
                  {queue[0].dentist.room && ` · ${queue[0].dentist.room}`}
                </p>
                <ul>
                  {queue.map((a, i) => (
                    <Row
                      key={a.id}
                      index={i}
                      appointment={a}
                      detail={`Chegou às ${clockOf(a.arrivedAt!)}, espera há ${minutesSince(a.arrivedAt!)} min${
                        a.calledAt ? `. Chamado às ${clockOf(a.calledAt)}` : ""
                      }`}
                    >
                      <Action primary busy={saving === a.id} onClick={() => visit(a, "call")}>
                        {a.calledAt ? "Chamar de novo" : "Chamar"}
                      </Action>
                      <Action busy={saving === a.id} onClick={() => move(a, "IN_PROGRESS")}>
                        Iniciar
                      </Action>
                      {isReception && (
                        <Action busy={saving === a.id} onClick={() => visit(a, "undo")}>
                          Desfazer
                        </Action>
                      )}
                    </Row>
                  ))}
                </ul>
              </div>
            ))}
          </Section>

          <div className="space-y-6">
            <Section title="A chegar" empty="Ninguém mais é esperado hoje.">
              {expected.map((a, i) => (
                <Row key={a.id} index={i} appointment={a} detail={a.dentist.user.name}>
                  {isReception && (
                    <Action primary busy={saving === a.id} onClick={() => visit(a, "arrive")}>
                      Chegou
                    </Action>
                  )}
                  {isReception && starts(a) <= clinicNow(new Date()).time && (
                    <Action busy={saving === a.id} onClick={() => markMissed(a)}>
                      Faltou
                    </Action>
                  )}
                </Row>
              ))}
            </Section>
            {isReception && requests > 0 && (
              <p className="text-sm text-gray-500">
                {requests === 1
                  ? "1 solicitação para hoje ainda não foi confirmada."
                  : `${requests} solicitações para hoje ainda não foram confirmadas.`}{" "}
                <a href="/kanban" className="text-indigo-600 font-medium">
                  Ver no Kanban
                </a>
              </p>
            )}
            <Section title="Em atendimento" empty="Nenhum atendimento agora.">
              {seeing.map((a, i) => (
                <Row key={a.id} index={i} appointment={a} detail={a.dentist.user.name}>
                  <Action busy={saving === a.id} onClick={() => move(a, "COMPLETED")}>
                    Concluir
                  </Action>
                </Row>
              ))}
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: React.ReactNode[];
}) {
  return (
    <section className="rise bg-white rounded-2xl border border-gray-200 overflow-hidden">
      <h2 className="px-4 py-3 border-b border-gray-200 text-sm font-semibold text-gray-900">
        {title}
      </h2>
      {children.length ? (
        <div className="divide-y divide-gray-100">{children}</div>
      ) : (
        <p className="px-4 py-8 text-center text-sm text-gray-500">{empty}</p>
      )}
    </section>
  );
}

function Row({
  appointment,
  detail,
  index,
  children,
}: {
  appointment: AppointmentWithRelations;
  detail: string;
  index: number;
  children: React.ReactNode;
}) {
  return (
    <Reveal index={index} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <span className="text-sm font-semibold text-gray-900 tabular-nums">
        {starts(appointment)}
      </span>
      <div className="flex-1 min-w-40">
        <p className="text-sm font-medium text-gray-900">{appointment.patient.user.name}</p>
        <p className="text-xs text-gray-500">{detail}</p>
        <PatientRecord
          patientId={appointment.patient.id}
          name={appointment.patient.user.name}
          className="text-xs text-indigo-600 font-medium py-1"
        />
        {appointment.status === "IN_PROGRESS" && (
          <StatusBadge status={appointment.status} className="mt-1" />
        )}
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </Reveal>
  );
}

function Action({
  primary = false,
  busy,
  onClick,
  children,
}: {
  primary?: boolean;
  busy: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      disabled={busy}
      onClick={onClick}
      className={`px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-50 ${
        primary
          ? "bg-indigo-600 hover:bg-indigo-700 text-white"
          : "border border-gray-300 text-gray-700 hover:bg-gray-50"
      }`}
    >
      {children}
    </button>
  );
}
