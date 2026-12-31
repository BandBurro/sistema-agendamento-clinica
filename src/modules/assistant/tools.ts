/**
 * The tools the model may call. They reach scheduling only through
 * SchedulingPort, and the model only ever sees handles (D1, S1, C1) that this
 * conversation issued, never real ids.
 */
import { z } from "zod";
import { weekdayOf } from "@/lib/clinic-time";
import {
  SchedulingError,
  type Appointment,
  type Patient,
  type Professional,
  type SchedulingInfo,
  type SchedulingPort,
  type Slot,
} from "./contract";
import type { ToolDefinition } from "./llm";

export interface PendingBooking {
  id: string;
  slot: Slot;
  professionalName: string;
  note?: string;
  /** Turn in which it was proposed. It can only be confirmed in a later one. */
  turn: number;
}

export interface ToolContext {
  port: SchedulingPort;
  info: SchedulingInfo;
  turn: number;
  newId: () => string;
  // Conversation state the tools read and change
  patient: Patient | null;
  candidates: Record<string, Patient>;
  professionals: Record<string, Professional>;
  slots: Record<string, Slot>;
  slotCount: number;
  pending: PendingBooking | null;
  // What happened during this turn
  booked: Appointment | null;
  handoff: string | null;
}

const WEEKDAY_PT: Record<string, string> = {
  SUNDAY: "domingo",
  MONDAY: "segunda-feira",
  TUESDAY: "terça-feira",
  WEDNESDAY: "quarta-feira",
  THURSDAY: "quinta-feira",
  FRIDAY: "sexta-feira",
  SATURDAY: "sábado",
};

export const weekdayPt = (date: string) => WEEKDAY_PT[weekdayOf(date)];

export function describeSlot(slot: Pick<Slot, "date" | "start">, professionalName: string) {
  const [, month, day] = slot.date.split("-");
  return `${weekdayPt(slot.date)}, ${day}/${month}, às ${slot.start}, com ${professionalName}`;
}

/** An outcome the model should read and react to, not a crash. */
class ToolError extends Error {}

function requirePatient(ctx: ToolContext): Patient {
  if (ctx.patient) return ctx.patient;
  throw new ToolError(
    Object.keys(ctx.candidates).length
      ? "Primeiro descubra para qual paciente é e chame select_patient."
      : "Este número não tem cadastro. Não é possível agendar por aqui: use handoff_to_human."
  );
}

/** Professionals by handle, stable for the whole conversation. */
async function loadProfessionals(ctx: ToolContext) {
  for (const professional of await ctx.port.listProfessionals()) {
    const known = Object.values(ctx.professionals).some((p) => p.id === professional.id);
    if (!known) ctx.professionals[`D${Object.keys(ctx.professionals).length + 1}`] = professional;
  }
  return ctx.professionals;
}

const handleOf = (ctx: ToolContext, id: string) =>
  Object.entries(ctx.professionals).find(([, p]) => p.id === id)?.[0];

interface Tool<T extends z.ZodType> {
  description: string;
  input: T;
  run: (ctx: ToolContext, input: z.output<T>) => Promise<unknown>;
}

const tool = <T extends z.ZodType>(t: Tool<T>) => t;

const SLOTS_SHOWN = 50;

export const TOOLS = {
  list_professionals: tool({
    description:
      "Lista os dentistas que atendem na clínica, com a especialidade de cada um. Use para escolher o profissional adequado ao que o paciente relatou.",
    input: z.object({}),
    run: async (ctx) =>
      Object.entries(await loadProfessionals(ctx)).map(([handle, p]) => ({
        professional: handle,
        name: p.name,
        specialty: p.specialty,
      })),
  }),

  find_slots: tool({
    description:
      "Consulta os horários realmente livres na agenda, do mais próximo ao mais distante. É a única fonte de disponibilidade: nunca ofereça um horário que não veio daqui. Período máximo de 31 dias.",
    input: z.object({
      from: z.string().describe("Primeira data, AAAA-MM-DD"),
      to: z.string().describe("Última data, AAAA-MM-DD"),
      professional: z
        .string()
        .optional()
        .describe("Código do dentista (ex.: D1). Omita para buscar em todos"),
      starts_from: z.string().optional().describe("Só horários a partir desta hora, HH:mm"),
      starts_before: z.string().optional().describe("Só horários antes desta hora, HH:mm"),
    }),
    run: async (ctx, input) => {
      await loadProfessionals(ctx);
      const professional = input.professional ? ctx.professionals[input.professional] : undefined;
      if (input.professional && !professional) {
        throw new ToolError("Dentista desconhecido. Use list_professionals.");
      }
      const found = await ctx.port.findSlots({
        professionalId: professional?.id,
        from: input.from,
        to: input.to,
        startsFrom: input.starts_from,
        startsBefore: input.starts_before,
        limit: SLOTS_SHOWN,
      });
      const slots = found.map((slot) => {
        const handle = `S${++ctx.slotCount}`;
        ctx.slots[handle] = slot;
        return {
          slot: handle,
          date: slot.date,
          weekday: weekdayPt(slot.date),
          start: slot.start,
          end: slot.end,
          professional: handleOf(ctx, slot.professionalId),
        };
      });
      return {
        slots,
        more:
          slots.length === SLOTS_SHOWN
            ? "Há mais horários além destes. Restrinja o período, a hora ou o dentista para vê-los."
            : undefined,
      };
    },
  }),

  list_my_appointments: tool({
    description: "Lista as próximas consultas do paciente desta conversa.",
    input: z.object({}),
    run: async (ctx) => {
      const patient = requirePatient(ctx);
      const appointments = await ctx.port.listAppointments({
        patientId: patient.id,
        statuses: ["pending", "confirmed", "in_progress"],
      });
      return appointments.map((a) => ({
        date: a.date,
        weekday: weekdayPt(a.date),
        start: a.start,
        professional: a.professional.name,
        status: a.status === "pending" ? "aguardando aprovação da clínica" : "confirmada",
      }));
    },
  }),

  select_patient: tool({
    description:
      "Define para qual paciente é o atendimento, quando o número pertence a mais de uma pessoa. Só chame depois que a pessoa disser quem é.",
    input: z.object({ patient: z.string().describe("Código do paciente (ex.: C1)") }),
    run: async (ctx, input) => {
      const patient = ctx.candidates[input.patient];
      if (!patient) throw new ToolError("Paciente desconhecido.");
      ctx.patient = patient;
      ctx.pending = null;
      return { ok: true };
    },
  }),

  propose_booking: tool({
    description:
      "Prepara o agendamento de um horário escolhido pelo paciente. Ainda NÃO agenda. Depois de chamar, mostre o resumo ao paciente e peça a confirmação dele. Chamar de novo substitui a proposta anterior.",
    input: z.object({
      slot: z.string().describe("Código do horário vindo de find_slots (ex.: S3)"),
      reason: z
        .string()
        .optional()
        .describe("Motivo da consulta em poucas palavras, como o paciente relatou"),
    }),
    run: async (ctx, input) => {
      const patient = requirePatient(ctx);
      const slot = ctx.slots[input.slot];
      if (!slot) throw new ToolError("Horário desconhecido. Use find_slots.");
      const clash = (
        await ctx.port.listAppointments({
          patientId: patient.id,
          statuses: ["pending", "confirmed"],
        })
      ).find((a) => a.date === slot.date && a.start < slot.end && slot.start < a.end);
      if (clash) {
        throw new ToolError(
          `O paciente já tem consulta nesse horário: ${describeSlot(clash, clash.professional.name)}. Avise e ofereça outro horário.`
        );
      }
      const professionalName = ctx.professionals[handleOf(ctx, slot.professionalId)!].name;
      ctx.pending = {
        id: ctx.newId(),
        slot,
        professionalName,
        note: input.reason?.slice(0, 300),
        turn: ctx.turn,
      };
      return {
        summary: describeSlot(slot, professionalName),
        next: "Mostre este resumo e pergunte se pode confirmar.",
      };
    },
  }),

  confirm_booking: tool({
    description:
      "Efetiva a proposta pendente. Só chame quando a última mensagem do paciente concordar claramente com o resumo já mostrado.",
    input: z.object({}),
    run: async (ctx) => {
      const patient = requirePatient(ctx);
      const { pending } = ctx;
      if (!pending) throw new ToolError("Não há proposta pendente. Use propose_booking.");
      if (pending.turn >= ctx.turn) {
        throw new ToolError(
          "O paciente ainda não viu este resumo. Mostre-o e espere a resposta antes de confirmar."
        );
      }
      try {
        const appointment = await ctx.port.book({
          patientId: patient.id,
          professionalId: pending.slot.professionalId,
          date: pending.slot.date,
          start: pending.slot.start,
          end: pending.slot.end,
          note: pending.note,
          idempotencyKey: `assistant:${pending.id}`,
        });
        ctx.pending = null;
        ctx.booked = appointment;
        return {
          booked: describeSlot(appointment, appointment.professional.name),
          status:
            appointment.status === "confirmed"
              ? "Consulta confirmada na agenda."
              : "Solicitação registrada. A clínica ainda vai aprovar: NÃO diga que está confirmada.",
        };
      } catch (err) {
        if (err instanceof SchedulingError && err.code === "CONFLICT") {
          ctx.pending = null;
          throw new ToolError(
            "NÃO foi agendado: o horário acabou de ser ocupado. Busque alternativas com find_slots e ofereça."
          );
        }
        if (err instanceof SchedulingError && err.code === "INVALID") {
          ctx.pending = null;
          throw new ToolError(
            "NÃO foi agendado: o paciente já tem outra consulta nesse mesmo horário. Veja list_my_appointments e ofereça outro horário."
          );
        }
        if (err instanceof SchedulingError && err.code === "FORBIDDEN") {
          ctx.pending = null;
          throw new ToolError(
            "NÃO foi agendado: o paciente já marcou por aqui o máximo de consultas futuras. Use handoff_to_human."
          );
        }
        throw err;
      }
    },
  }),

  handoff_to_human: tool({
    description:
      "Passa a conversa para a equipe da clínica. Use para remarcar ou cancelar, número sem cadastro, urgência, dúvida clínica, valores e convênios, reclamação, ou se a pessoa pedir um atendente. Depois de chamar, avise que a equipe vai continuar por aqui.",
    input: z.object({ reason: z.string().describe("Resumo para a equipe, em uma frase") }),
    run: async (ctx, input) => {
      ctx.handoff = input.reason;
      return { ok: true };
    },
  }),
};

export type ToolName = keyof typeof TOOLS;

/** What the model is told about the tools. */
export const TOOL_DEFINITIONS: ToolDefinition[] = Object.entries(TOOLS).map(([name, t]) => {
  const parameters: Record<string, unknown> = { ...z.toJSONSchema(t.input) };
  delete parameters.$schema;
  return { name, description: t.description, parameters };
});

export async function runTool(
  ctx: ToolContext,
  name: string,
  rawInput: unknown
): Promise<{ content: string; isError: boolean }> {
  try {
    if (!Object.hasOwn(TOOLS, name)) throw new ToolError(`Ferramenta desconhecida: ${name}`);
    const definition = TOOLS[name as ToolName] as unknown as Tool<z.ZodType>;
    const input = definition.input.safeParse(rawInput);
    if (!input.success) throw new ToolError(z.prettifyError(input.error));
    return { content: JSON.stringify(await definition.run(ctx, input.data)), isError: false };
  } catch (err) {
    if (err instanceof ToolError) return { content: err.message, isError: true };
    // Bad dates and the like are the model's to correct; an outage is not
    if (err instanceof SchedulingError && err.code === "INVALID") {
      return { content: err.message, isError: true };
    }
    throw err;
  }
}
