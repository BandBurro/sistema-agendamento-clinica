"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api-error";
import type { listConversations, readConversation } from "@/modules/assistant/inbox";
import { SkeletonList } from "@/components/ui/Loading";
import { Reveal } from "@/components/ui/Motion";

type List = Awaited<ReturnType<typeof listConversations>>;
type Conversation = NonNullable<Awaited<ReturnType<typeof readConversation>>>;

const HANDLED_BY = {
  assistant: { label: "Assistente", style: "bg-gray-100 text-gray-600" },
  staff: { label: "Com a equipe", style: "bg-requested-tint text-requested-ink" },
  stopped: { label: "Paciente pediu para parar", style: "bg-gray-100 text-gray-600" },
};
const REFRESH_MS = 20_000;
const when = (date: Date | string) => format(new Date(date), "dd/MM HH:mm");
const title = (c: { patients: string[]; phone: string }) => c.patients.join(", ") || `+${c.phone}`;

function HandledBy({ value }: { value: keyof typeof HANDLED_BY }) {
  const { label, style } = HANDLED_BY[value];
  return (
    <span className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${style}`}>
      {label}
    </span>
  );
}

/** Read-only: staff answer on the clinic's own WhatsApp. */
export function ConversationsClient({ initial }: { initial: List }) {
  const [list, setList] = useState(initial);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [open, setOpen] = useState<Conversation | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    const [newList, conversation] = await Promise.all([
      fetch(`/api/conversations?page=${page}`).then((r) => (r.ok ? r.json() : null)),
      openId ? fetch(`/api/conversations/${openId}`).then((r) => (r.ok ? r.json() : null)) : null,
    ]).catch(() => [null, null]);
    return { newList, conversation };
  }, [page, openId]);

  useEffect(() => {
    let current = true;
    const run = () =>
      refresh().then(({ newList, conversation }) => {
        if (!current) return;
        if (newList) setList(newList);
        if (conversation) setOpen(conversation);
      });
    run();
    const timer = setInterval(run, REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  async function hand(handledBy: "staff" | "assistant") {
    setSaving(true);
    try {
      const res = await fetch(`/api/conversations/${openId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handledBy }),
      });
      if (!res.ok) toast.error(await errorMessage(res, "Não foi possível salvar."));
      else {
        const updated: Conversation = await res.json();
        setOpen(updated);
        setList((l) => ({
          ...l,
          conversations: l.conversations.map((c) =>
            c.id === updated.id ? { ...c, handledBy: updated.handledBy } : c
          ),
        }));
      }
    } catch {
      toast.error("Erro de conexão.");
    } finally {
      setSaving(false);
    }
  }

  const shown = open && open.id === openId ? open : null;
  return (
    <div className="h-full flex">
      <section
        className={`${openId ? "hidden md:flex" : "flex"} w-full md:w-80 shrink-0 flex-col border-r border-gray-200 overflow-y-auto`}
      >
        <h1 className="text-xl font-bold text-gray-900 px-4 py-4">Conversas</h1>
        {list.conversations.length === 0 && (
          <p className="px-4 text-sm text-gray-500">Nenhuma conversa no WhatsApp ainda.</p>
        )}
        <ul>
          {list.conversations.map((c, i) => (
            <Reveal as="li" key={c.id} index={i}>
              <button
                onClick={() => setOpenId(c.id)}
                aria-current={c.id === openId}
                className={`w-full text-left px-4 py-3 border-t border-gray-100 ${
                  c.id === openId ? "bg-indigo-50" : "hover:bg-gray-50"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-gray-900 truncate">{title(c)}</span>
                  <span className="text-xs text-gray-500 tabular-nums">
                    {when(c.lastMessageAt)}
                  </span>
                </span>
                <span className="block text-xs text-gray-500 truncate mt-1">{c.preview}</span>
                {c.handledBy !== "assistant" && (
                  <span className="block mt-1.5">
                    <HandledBy value={c.handledBy} />
                  </span>
                )}
              </button>
            </Reveal>
          ))}
        </ul>
        {(page > 1 || list.more) && (
          <div className="flex justify-between px-4 py-3 text-sm text-gray-600">
            <button
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
              className="disabled:opacity-40"
            >
              Anterior
            </button>
            <button
              disabled={!list.more}
              onClick={() => setPage(page + 1)}
              className="disabled:opacity-40"
            >
              Próxima
            </button>
          </div>
        )}
      </section>

      <section className={`${openId ? "flex" : "hidden md:flex"} flex-1 min-w-0 flex-col`}>
        {!openId ? (
          <p className="m-auto text-sm text-gray-500">Escolha uma conversa.</p>
        ) : !shown ? (
          <div className="p-4">
            <SkeletonList className="h-12" />
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-gray-200">
              <button onClick={() => setOpenId(null)} className="md:hidden text-sm text-indigo-600">
                Voltar
              </button>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-gray-900 truncate">{title(shown)}</h2>
                <p className="text-xs text-gray-500">+{shown.phone}</p>
              </div>
              <HandledBy value={shown.handledBy} />
              {shown.handledBy !== "stopped" && (
                <button
                  disabled={saving}
                  onClick={() => hand(shown.handledBy === "staff" ? "assistant" : "staff")}
                  className="px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {shown.handledBy === "staff" ? "Devolver à assistente" : "Assumir conversa"}
                </button>
              )}
            </header>
            <ol className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
              {shown.messages.map((m) => (
                <li
                  key={m.id}
                  className={`rise max-w-[80%] w-fit rounded-lg px-3 py-2 text-sm whitespace-pre-wrap break-words ${
                    m.direction === "OUTBOUND"
                      ? "ml-auto bg-indigo-50 text-gray-900"
                      : "bg-gray-100 text-gray-900"
                  }`}
                >
                  {m.text}
                  <span className="block text-xs text-gray-500 mt-1 tabular-nums">
                    {m.direction === "OUTBOUND" ? "Assistente" : "Paciente"}, {when(m.createdAt)}
                    {m.direction === "OUTBOUND" && !m.handledAt && ", ainda não enviada"}
                  </span>
                </li>
              ))}
            </ol>
            <p className="px-4 py-3 border-t border-gray-200 text-xs text-gray-500">
              Para responder, use o WhatsApp da clínica. A assistente fica em silêncio por 12 horas
              quando a equipe assume.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
