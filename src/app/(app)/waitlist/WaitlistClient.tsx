"use client";

import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { SkeletonList } from "@/components/ui/Loading";
import { Expand, Reveal } from "@/components/ui/Motion";
import { errorMessage } from "@/lib/api-error";
import { clinicToday } from "@/lib/clinic-time";
import { sameSpecialty, uniqueSpecialties } from "@/lib/specialties";
import { utcDateToLocal } from "@/lib/time";
import type { WaitlistItem } from "@/modules/waitlist";

interface Professional {
  id: string;
  name: string;
  specialty: string;
}

const REFRESH_MS = 60_000;
const INPUT =
  "block w-full mt-1.5 px-3 py-2 border border-control rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500";

const day = (date: string) => format(utcDateToLocal(date), "EEEEEE, dd/MM", { locale: ptBR });

/** Sends a change and tells the person when it was refused. */
async function send(url: string, method: string, body?: object): Promise<boolean> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!res?.ok) {
    toast.error(res ? await errorMessage(res, "Não foi possível salvar.") : "Erro de conexão.");
  }
  return Boolean(res?.ok);
}

export function WaitlistClient({ professionals }: { professionals: Professional[] }) {
  const [items, setItems] = useState<WaitlistItem[] | null>(null);
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/waitlist").catch(() => null);
    if (res?.ok) setItems(await res.json());
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // Someone who can be helped now comes first
  const sorted = [...(items ?? [])].sort(
    (a, b) => Number(b.choices.length > 0) - Number(a.choices.length > 0)
  );

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Encaixes</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Quem espera uma vaga ou quer antecipar a consulta
          </p>
        </div>
        <button
          onClick={() => setAdding((v) => !v)}
          className="bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium px-4 py-2 rounded-lg"
        >
          {adding ? "Cancelar" : "Colocar na lista"}
        </button>
      </div>

      <Expand open={adding} gap={24}>
        <AddForm
          professionals={professionals}
          onAdded={() => {
            setAdding(false);
            refresh();
          }}
        />
      </Expand>

      {!items ? (
        <SkeletonList className="h-28" />
      ) : sorted.length === 0 ? (
        <p className="bg-white rounded-2xl border border-gray-200 px-6 py-12 text-center text-sm text-gray-500">
          Ninguém na lista. Pacientes entram por aqui, pelo agendamento ou pelo portal.
        </p>
      ) : (
        <ul className="space-y-3">
          {sorted.map((item, i) => (
            <Reveal as="li" key={item.id} index={i}>
              <Entry item={item} onChanged={refresh} />
            </Reveal>
          ))}
        </ul>
      )}
    </div>
  );
}

function Entry({ item, onChanged }: { item: WaitlistItem; onChanged: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const keyOf = (c: WaitlistItem["choices"][number]) => `${c.date} ${c.start} ${c.professionalId}`;
  const choice = item.choices.find((c) => keyOf(c) === picked);

  async function run(url: string, method: string, done: string, body?: object) {
    setSaving(true);
    const ok = await send(url, method, body);
    setSaving(false);
    if (ok) toast.success(done);
    onChanged();
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-gray-900">{item.patient}</p>
          <p className="text-xs text-gray-500 mt-0.5">
            {item.professional ?? "Qualquer profissional"} · {item.specialty}
            {item.current &&
              ` · já tem consulta em ${day(item.current.date)} ${item.current.start}`}
            {item.until && ` · até ${day(item.until)}`}
          </p>
          {item.answeredAt ? (
            <p className="text-xs font-medium text-green-700 mt-1">
              Respondeu à oferta. Veja em Conversas e confirme.
            </p>
          ) : (
            item.offeredAt && (
              <p className="text-xs text-gray-500 mt-1">Avisado por WhatsApp, sem resposta</p>
            )
          )}
        </div>
        <button
          disabled={saving}
          onClick={() => run(`/api/waitlist/${item.id}`, "DELETE", "Fora da lista.")}
          className="text-sm font-medium text-gray-500 hover:text-gray-900 disabled:opacity-50"
        >
          Tirar da lista
        </button>
      </div>

      {item.choices.length === 0 ? (
        <p className="text-sm text-gray-500 mt-3">Nenhum horário livre que sirva por enquanto.</p>
      ) : (
        <div className="flex flex-wrap gap-2 mt-3">
          {item.choices.map((c) => (
            <button
              key={keyOf(c)}
              aria-pressed={keyOf(c) === picked}
              onClick={() => setPicked(keyOf(c) === picked ? null : keyOf(c))}
              className={`px-3 py-2 rounded-lg border text-sm tabular-nums text-left ${
                keyOf(c) === picked
                  ? "bg-indigo-600 border-indigo-600 text-white"
                  : "bg-white border-gray-300 text-gray-700 hover:bg-indigo-50"
              }`}
            >
              {day(c.date)}, {c.start}
              {!item.professional && (
                <span className="block text-xs opacity-80">{c.professional}</span>
              )}
            </button>
          ))}
        </div>
      )}

      <Expand open={!!choice}>
        <div className="flex flex-wrap gap-2 pt-3">
          <button
            disabled={saving}
            onClick={() =>
              run(
                `/api/waitlist/${item.id}/book`,
                "POST",
                item.current ? "Consulta antecipada." : "Consulta marcada.",
                choice
              )
            }
            className="px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
          >
            {item.current ? "Antecipar consulta" : "Marcar consulta"}
          </button>
          <button
            disabled={saving}
            onClick={() =>
              run(`/api/waitlist/${item.id}/offer`, "POST", "Mensagem enviada para a fila.", choice)
            }
            className="px-3 py-2 rounded-lg text-sm font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Avisar por WhatsApp
          </button>
        </div>
      </Expand>
    </div>
  );
}

function AddForm({
  professionals,
  onAdded,
}: {
  professionals: Professional[];
  onAdded: () => void;
}) {
  const [patients, setPatients] = useState<{ id: string; user: { name: string } }[]>([]);
  const [specialty, setSpecialty] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/patients?view=names")
      .then((r) => (r.ok ? r.json() : []))
      .then(setPatients)
      .catch(() => {});
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setSaving(true);
    const ok = await send("/api/waitlist", "POST", {
      patientId: data.get("patientId"),
      specialty,
      dentistId: data.get("dentistId") || null,
      until: data.get("until") || null,
    });
    setSaving(false);
    if (ok) onAdded();
  }

  return (
    <form
      onSubmit={submit}
      className="bg-white rounded-2xl border border-gray-200 p-6 grid sm:grid-cols-2 gap-4"
    >
      <label className="text-sm font-medium text-gray-700">
        Paciente
        <select name="patientId" required defaultValue="" className={INPUT}>
          <option value="" disabled>
            Selecione um paciente
          </option>
          {patients.map((p) => (
            <option key={p.id} value={p.id}>
              {p.user.name}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium text-gray-700">
        Especialidade
        <select
          required
          value={specialty}
          onChange={(e) => setSpecialty(e.target.value)}
          className={INPUT}
        >
          <option value="" disabled>
            Selecione
          </option>
          {uniqueSpecialties(professionals.map((p) => p.specialty)).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium text-gray-700">
        Profissional
        <select key={specialty} name="dentistId" className={INPUT}>
          <option value="">Qualquer profissional</option>
          {professionals
            .filter((p) => sameSpecialty(p.specialty, specialty))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </label>
      <label className="text-sm font-medium text-gray-700">
        Até que dia <span className="text-gray-400 font-normal">(opcional)</span>
        <input name="until" type="date" min={clinicToday()} className={INPUT} />
      </label>
      <button
        disabled={saving}
        className="sm:col-span-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-sm font-medium py-2.5 rounded-lg"
      >
        Colocar na lista
      </button>
    </form>
  );
}
