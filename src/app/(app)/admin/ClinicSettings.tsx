"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api-error";
import { utcDateToLocal, utcTimeToLocal } from "@/lib/time";
import { SkeletonList } from "@/components/ui/Loading";
import { Reveal } from "@/components/ui/Motion";

const INPUT =
  "w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500";
const BUTTON =
  "bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors";
const REMOVE = "text-xs text-gray-500 hover:text-red-700 underline transition-colors";

/** A list from the API, with the two changes it allows. */
function useList<T>(url: string) {
  const [items, setItems] = useState<T[] | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(url);
    if (res.ok) setItems(await res.json());
    else toast.error(await errorMessage(res, "Não foi possível carregar a lista."));
  }, [url]);

  useEffect(() => {
    load();
  }, [load]);

  /** Returns the saved item, or null after telling the person why it failed. */
  async function add(body: object): Promise<Record<string, unknown> | null> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      toast.error(await errorMessage(res, "Não foi possível salvar."));
      return null;
    }
    await load();
    return res.json();
  }

  async function remove(id: string) {
    const res = await fetch(`${url}/${id}`, { method: "DELETE" });
    if (!res.ok) toast.error(await errorMessage(res, "Não foi possível remover."));
    await load();
  }

  return { items, add, remove };
}

function Card({
  title,
  hint,
  form,
  empty,
  items,
}: {
  title: string;
  hint: string;
  form?: React.ReactNode;
  empty: string;
  items: React.ReactNode[] | null;
}) {
  return (
    <div className="rise bg-white rounded-2xl border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-200">
        <h2 className="text-base font-semibold text-gray-900">{title}</h2>
        <p className="text-xs text-gray-500 mt-0.5">{hint}</p>
      </div>
      {form && <div className="p-6 border-b border-gray-200 bg-gray-50">{form}</div>}
      {items?.length ? (
        <ul className="divide-y divide-gray-100">{items}</ul>
      ) : items ? (
        <p className="px-6 py-12 text-center text-sm text-gray-500">{empty}</p>
      ) : (
        <div className="p-6">
          <SkeletonList className="h-8" />
        </div>
      )}
    </div>
  );
}

interface Service {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number | null;
}

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function ServicesTab() {
  const { items, add, remove } = useList<Service>("/api/services");
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const price = String(data.get("price"));
    setSaving(true);
    const saved = await add({
      name: data.get("name"),
      durationMinutes: Number(data.get("duration")),
      priceCents: price ? Math.round(Number(price) * 100) : null,
    });
    setSaving(false);
    if (saved) form.reset();
  }

  return (
    <Card
      title="Serviços"
      hint="A duração define o horário de término ao criar um agendamento. Salvar um nome que já existe atualiza o serviço."
      empty="Nenhum serviço cadastrado."
      form={
        <form onSubmit={submit} className="grid sm:grid-cols-4 gap-3 items-end">
          <label className="text-sm text-gray-700">
            Nome
            <input name="name" required placeholder="Consulta de retorno" className={INPUT} />
          </label>
          <label className="text-sm text-gray-700">
            Duração (min)
            <input
              name="duration"
              type="number"
              required
              min={5}
              max={480}
              step={5}
              defaultValue={60}
              className={INPUT}
            />
          </label>
          <label className="text-sm text-gray-700">
            Preço (opcional)
            <input name="price" type="number" min={0} step="0.01" className={INPUT} />
          </label>
          <button disabled={saving} className={BUTTON}>
            Salvar serviço
          </button>
        </form>
      }
      items={
        items &&
        items.map((s, i) => (
          <Reveal
            as="li"
            key={s.id}
            index={i}
            className="flex items-center gap-4 px-6 py-3 text-sm"
          >
            <span className="flex-1 font-medium text-gray-900">{s.name}</span>
            <span className="text-gray-500">{s.durationMinutes} min</span>
            <span className="text-gray-500 w-24 text-right">
              {s.priceCents === null ? "—" : money.format(s.priceCents / 100)}
            </span>
            <button onClick={() => remove(s.id)} className={REMOVE}>
              Remover
            </button>
          </Reveal>
        ))
      }
    />
  );
}

interface TimeOff {
  id: string;
  dentist: { user: { name: string } } | null;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  reason: string | null;
}

const day = (date: string) => format(utcDateToLocal(date), "dd/MM/yyyy");
const hour = (time: string) => format(utcTimeToLocal(time), "HH:mm");

/** Without `dentists` the list is only for reading. */
export function TimeOffTab({ dentists }: { dentists?: { id: string; user: { name: string } }[] }) {
  const { items, add, remove } = useList<TimeOff>("/api/time-off");
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(
      [...new FormData(form)].map(([key, value]) => [key, value || null])
    );
    setSaving(true);
    const saved = await add({ ...data, endDate: data.endDate ?? data.startDate });
    setSaving(false);
    if (!saved) return;
    form.reset();
    const affected = Number(saved.affected);
    if (affected) {
      toast.warning(
        affected === 1
          ? "Já existe 1 agendamento nesse período. Remarque ou cancele."
          : `Já existem ${affected} agendamentos nesse período. Remarque ou cancele.`
      );
    }
  }

  return (
    <Card
      title="Folgas e fechamentos"
      hint={
        dentists
          ? "Bloqueiam novos agendamentos em todas as telas e no WhatsApp. Os já marcados continuam."
          : "Suas folgas e os dias em que a clínica fecha. Para mudar, fale com a recepção."
      }
      empty="Nenhuma folga ou fechamento marcado."
      form={
        dentists && (
          <form onSubmit={submit} className="grid sm:grid-cols-3 gap-3 items-end">
            <label className="text-sm text-gray-700">
              Quem
              <select name="dentistId" className={INPUT}>
                <option value="">Clínica inteira</option>
                {dentists.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.user.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm text-gray-700">
              Primeiro dia
              <input name="startDate" type="date" required className={INPUT} />
            </label>
            <label className="text-sm text-gray-700">
              Último dia (opcional)
              <input name="endDate" type="date" className={INPUT} />
            </label>
            <label className="text-sm text-gray-700">
              Das (vazio = dia todo)
              <input name="startTime" type="time" className={INPUT} />
            </label>
            <label className="text-sm text-gray-700">
              Até
              <input name="endTime" type="time" className={INPUT} />
            </label>
            <label className="text-sm text-gray-700">
              Motivo (opcional)
              <input name="reason" placeholder="Férias" className={INPUT} />
            </label>
            <button disabled={saving} className={BUTTON}>
              Bloquear período
            </button>
          </form>
        )
      }
      items={
        items &&
        items.map((t, i) => (
          <Reveal
            as="li"
            key={t.id}
            index={i}
            className="flex items-center gap-4 px-6 py-3 text-sm"
          >
            <span className="flex-1">
              <span className="font-medium text-gray-900">
                {t.dentist?.user.name ?? "Clínica inteira"}
              </span>
              {t.reason && <span className="text-gray-500"> · {t.reason}</span>}
            </span>
            <span className="text-gray-500">
              {day(t.startDate)}
              {t.endDate !== t.startDate && ` a ${day(t.endDate)}`}
              {t.startTime && t.endTime && `, ${hour(t.startTime)}–${hour(t.endTime)}`}
            </span>
            {dentists && (
              <button onClick={() => remove(t.id)} className={REMOVE}>
                Remover
              </button>
            )}
          </Reveal>
        ))
      }
    />
  );
}
