"use client";

import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { NewPatientModal } from "@/components/ui/NewPatientModal";
import { PatientRecord } from "@/components/ui/PatientRecord";
import type { AppointmentStatus, Role } from "@/generated/prisma/client";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api-error";
import { utcDateToLocal } from "@/lib/time";
import { Reveal } from "@/components/ui/Motion";

interface PatientRow {
  id: string;
  phone: string;
  privacyAcceptedAt: Date | string | null;
  user: { id: string; name: string; email: string | null; active: boolean };
  appointments: { status: AppointmentStatus; date: Date | string }[];
}

interface Props {
  role: Role;
  initial: { patients: PatientRow[]; total: number };
}

const PER_PAGE = 50; // PATIENTS_PER_PAGE on the server

function NoBadge() {
  return (
    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border bg-gray-100 text-gray-500 border-gray-300">
      Sem consultas
    </span>
  );
}

function SearchIcon() {
  return (
    <svg
      className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
      />
    </svg>
  );
}

/** Columns left out where the table would not fit. Editing a patient shows the email. */
const NARROW: Record<string, string> = {
  Email: "hidden xl:table-cell",
  "Última consulta": "hidden lg:table-cell",
  Status: "hidden md:table-cell",
};

export function PatientsClient({ role, initial }: Props) {
  const [{ patients, total }, setResult] = useState(initial);
  const [search, setSearch] = useState("");
  /** The search the list on screen answers. */
  const [shown, setShown] = useState("");
  const [page, setPage] = useState(1);
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const canEdit = role !== "DENTIST";
  const latest = useRef(0);

  async function load(query: string, toPage: number) {
    const request = ++latest.current;
    const params = new URLSearchParams({ q: query, page: String(toPage) });
    const res = await fetch(`/api/patients?${params}`);
    // A slow answer must not replace a newer one
    if (!res.ok || request !== latest.current) return;
    setResult(await res.json());
    setShown(query);
    setPage(toPage);
  }

  async function erase({ id, user }: PatientRow) {
    const sure = window.confirm(
      `Excluir os dados pessoais de ${user.name}? Isso apaga nome, contato, endereço, observações médicas e conversas, e não pode ser desfeito.\n\nConfirme antes se a clínica ainda precisa guardar o prontuário por lei.`
    );
    if (!sure) return;
    const res = await fetch(`/api/patients/${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      toast.error(res ? await errorMessage(res, "Não foi possível excluir.") : "Erro de conexão.");
      return;
    }
    toast.success("Dados pessoais excluídos.");
    load(shown, page);
  }

  useEffect(() => {
    if (search.trim() === shown) return;
    const timer = setTimeout(() => load(search.trim(), 1), 250);
    return () => clearTimeout(timer);
  }, [search, shown]);

  const pages = Math.max(1, Math.ceil(total / PER_PAGE));

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Pacientes</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {total} paciente{total !== 1 ? "s" : ""} {shown ? "encontrado" : "cadastrado"}
            {total !== 1 ? "s" : ""}
          </p>
        </div>
        {canEdit && (
          <button
            onClick={() => setShowNewPatient(true)}
            className="bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.5}
                d="M12 4v16m8-8H4"
              />
            </svg>
            Novo Paciente
          </button>
        )}
      </div>

      {/* Barra de busca */}
      <div className="relative">
        <SearchIcon />
        <input
          type="text"
          placeholder="Buscar por nome, email ou telefone..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-9 pr-4 py-2.5 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
        />
      </div>

      {/* Tabela */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200">
                {["Nome", "Email", "Telefone", "Última consulta", "Status", "Ações"].map((h) => (
                  <th
                    key={h}
                    className={`text-left px-4 py-3 text-xs font-medium text-gray-500 ${NARROW[h] ?? ""}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {patients.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-gray-400 text-sm">
                    {shown
                      ? "Nenhum paciente encontrado para essa busca."
                      : "Nenhum paciente cadastrado ainda."}
                  </td>
                </tr>
              ) : (
                patients.map((patient, i) => {
                  const lastAppt = patient.appointments[0] ?? null;
                  return (
                    <Reveal
                      as="tr"
                      key={patient.id}
                      index={i}
                      className="border-b border-gray-100 hover:bg-gray-50 transition-colors"
                    >
                      {/* Nome com avatar */}
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center shrink-0">
                            <span className="text-xs font-semibold text-indigo-700">
                              {patient.user.name.charAt(0).toUpperCase()}
                            </span>
                          </div>
                          <div>
                            <span className="font-medium text-gray-900">{patient.user.name}</span>
                            {canEdit && !patient.privacyAcceptedAt && (
                              <span
                                title="Mostre o aviso de privacidade ao paciente e registre o aceite em Editar"
                                className="block text-xs text-amber-700"
                              >
                                Aceite pendente
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Email */}
                      <td className="hidden xl:table-cell px-4 py-3 text-gray-500">
                        {patient.user.email ?? "—"}
                      </td>

                      {/* Telefone */}
                      <td className="px-4 py-3 text-gray-500">{patient.phone || "—"}</td>

                      {/* Última consulta */}
                      <td className="hidden lg:table-cell px-4 py-3 text-gray-500">
                        {lastAppt
                          ? format(utcDateToLocal(lastAppt.date), "dd/MM/yyyy", { locale: ptBR })
                          : "—"}
                      </td>

                      {/* Badge de status colorido */}
                      <td className="hidden md:table-cell px-4 py-3">
                        {lastAppt ? <StatusBadge status={lastAppt.status} /> : <NoBadge />}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1.5 sm:flex-row sm:gap-4 whitespace-nowrap">
                          {role !== "RECEPTIONIST" && (
                            <PatientRecord patientId={patient.id} name={patient.user.name} />
                          )}
                          {canEdit && (
                            <button
                              onClick={() => setEditing(patient.id)}
                              className="text-indigo-600 font-medium"
                            >
                              Editar
                            </button>
                          )}
                          {role === "ADMIN" && (
                            <>
                              <a
                                href={`/api/patients/${patient.id}/export`}
                                download
                                className="text-indigo-600 font-medium"
                              >
                                Exportar
                              </a>
                              <button
                                onClick={() => erase(patient)}
                                className="text-red-600 font-medium"
                              >
                                Excluir dados
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </Reveal>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm text-gray-500">
          <button
            onClick={() => load(shown, page - 1)}
            disabled={page === 1}
            className="px-3 py-1.5 border border-gray-300 rounded-lg disabled:opacity-40"
          >
            Anterior
          </button>
          Página {page} de {pages}
          <button
            onClick={() => load(shown, page + 1)}
            disabled={page === pages}
            className="px-3 py-1.5 border border-gray-300 rounded-lg disabled:opacity-40"
          >
            Próxima
          </button>
        </div>
      )}

      {editing && (
        <NewPatientModal
          patientId={editing}
          onClose={() => setEditing(null)}
          onCreated={() => load(shown, page)}
        />
      )}

      {/* Modal de novo paciente */}
      {showNewPatient && (
        <NewPatientModal
          onClose={() => setShowNewPatient(false)}
          onCreated={() => {
            setShowNewPatient(false);
            load(shown, page);
          }}
        />
      )}
    </div>
  );
}
