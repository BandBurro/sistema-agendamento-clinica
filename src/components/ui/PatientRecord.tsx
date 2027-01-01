"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { clinicToday } from "@/lib/clinic-time";
import { errorMessage } from "@/lib/api-error";
import { formatStoredPhone } from "./NewPatientModal";
import { Skeleton } from "./Loading";

interface PatientDetails {
  name: string;
  phone: string;
  dateOfBirth: string;
  /** Sent only to those who may read and change it. */
  medicalNotes?: string | null;
}

/** Full years between two YYYY-MM-DD dates. */
export function ageOn(birth: string, today: string): number {
  const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4));
  return today.slice(5) < birth.slice(5) ? years - 1 : years;
}

/** Opens what whoever sees the patient needs to know about them, medical notes included. */
export function PatientRecord({
  patientId,
  name,
  className = "text-sm text-indigo-600 hover:text-indigo-800 font-medium",
}: {
  patientId: string;
  name: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Ver ficha de ${name}`}
        className={className}
      >
        Ver ficha
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md bg-white p-6">
          <DialogTitle className="font-semibold text-gray-900 text-lg pr-8">{name}</DialogTitle>
          <DialogDescription className="sr-only">Ficha do paciente</DialogDescription>
          {open && <Details patientId={patientId} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Details({ patientId }: { patientId: string }) {
  const [patient, setPatient] = useState<PatientDetails | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    fetch(`/api/patients/${patientId}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((found) => current && setPatient(found))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [patientId]);

  if (failed) {
    return (
      <p role="alert" className="text-sm text-red-600">
        Não foi possível carregar a ficha.
      </p>
    );
  }
  if (!patient) return <Skeleton className="h-32" />;

  const born = patient.dateOfBirth.split("-").reverse().join("/");
  return (
    <div className="space-y-4 text-sm">
      {patient.medicalNotes !== undefined && (
        <MedicalNotes patientId={patientId} saved={patient.medicalNotes ?? ""} />
      )}
      <dl className="grid grid-cols-2 gap-4">
        <div>
          <dt className="text-xs text-gray-500 mb-0.5">Nascimento</dt>
          <dd className="text-gray-900">
            {born} ({ageOn(patient.dateOfBirth, clinicToday())} anos)
          </dd>
        </div>
        <div>
          <dt className="text-xs text-gray-500 mb-0.5">Telefone</dt>
          <dd className="text-gray-900">{formatStoredPhone(patient.phone) || "—"}</dd>
        </div>
      </dl>
    </div>
  );
}

function MedicalNotes({ patientId, saved }: { patientId: string; saved: string }) {
  const [current, setCurrent] = useState(saved);
  const [text, setText] = useState(saved);
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await fetch(`/api/patients/${patientId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ medicalNotes: text }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      toast.error(res ? await errorMessage(res, "Não foi possível salvar.") : "Erro de conexão.");
      return;
    }
    setCurrent(text);
    toast.success("Observações médicas salvas.");
  }

  return (
    <form onSubmit={save} className="space-y-2">
      <label htmlFor="medical-notes" className="block text-sm font-medium text-gray-700">
        Observações médicas
      </label>
      <textarea
        id="medical-notes"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="Nada registrado. Escreva aqui alergias e condições relevantes."
        className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />
      <p className="text-xs text-gray-500">
        A recepção não vê este campo. O paciente pode baixar o que está escrito aqui.
      </p>
      {text !== current && (
        <button
          disabled={saving}
          className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
        >
          {saving ? "Salvando..." : "Salvar"}
        </button>
      )}
    </form>
  );
}
