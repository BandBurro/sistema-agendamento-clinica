/**
 * The tools the model may call. They reach scheduling only through
 * SchedulingPort, and the model only ever sees handles (D1, S1, C1) that this
 * conversation issued, never real ids.
 */
import { sameSpecialty } from "@/lib/specialties";
import { findSlotsAmong } from "./slots";
import { z } from "zod";
import { addDays, toMinutes, weekdayOf } from "@/lib/clinic-time";
import {
  SchedulingError,
  type Appointment,
  type Patient,
  type Professional,
  type SchedulingErrorCode,
  type SchedulingInfo,
  type SchedulingPort,
  type Slot,
} from "./contract";
import type { ToolDefinition } from "./llm";

/** Something the patient was asked to agree to. */
export interface Proposal {
  id: string;
  /** Absent in conversations stored before there was more than booking. */
  kind?: "book" | "reschedule" | "cancel";
  /** The new time, or the time being cancelled. */
  slot: Slot;
  professionalName: string;
  /** What is being changed; absent for a new booking. */
  appointmentId?: string;
  note?: string;
  /** Turn in which it was proposed. It can only be confirmed in a later one. */
  turn: number;
}

export interface ToolContext {
  port: SchedulingPort;
  info: SchedulingInfo;
  turn: number;
  /** The number writing, "+5511987654321". */
  phone: string;
  today: string;
  newId: () => string;
  // Conversation state the tools read and change
  patient: Patient | null;
  candidates: Record<string, Patient>;
  professionals: Record<string, Professional>;
  slots: Record<string, Slot>;
  slotCount: number;
  appointments: Record<string, Appointment>;
  pending: Proposal | null;
  /** The notice this conversation was sent, and in which turn. */
  noticeSent: { version: string; turn: number } | null;
  // What happened during this turn
  /** The appointment booked, moved or cancelled, as it is now. */
  booked: Appointment | null;
  /** For staff to know, when no one needs to act. */
  notice: string | null;
  handoff: string | null;
  /** The reply must carry the privacy notice. */
  noticeDue: boolean;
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
      : ctx.info.capabilities.registerPatient
        ? "Este número não tem cadastro. Peça nome completo e data de nascimento e chame register_patient."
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

/** Shows an appointment to the model under a handle it can use to change it. */
export function issueAppointment(ctx: ToolContext, a: Appointment) {
  const known = Object.entries(ctx.appointments).find(([, other]) => other.id === a.id)?.[0];
  const handle = known ?? `A${Object.keys(ctx.appointments).length + 1}`;
  ctx.appointments[handle] = a;
  return {
    appointment: handle,
    date: a.date,
    weekday: weekdayPt(a.date),
    start: a.start,
    professional: a.professional.name,
    status: STATUS_PT[a.status],
    attendance_confirmed: a.attendanceConfirmed,
  };
}

const STATUS_PT: Record<Appointment["status"], string> = {
  pending: "aguardando aprovação da clínica",
  confirmed: "confirmada",
  in_progress: "em atendimento",
  completed: "realizada",
  no_show: "não compareceu",
  cancelled: "cancelada",
};

/** One of this patient's appointments, as the scheduling system has it now. */
async function loadAppointment(ctx: ToolContext, handle: string): Promise<Appointment> {
  const patient = requirePatient(ctx);
  const known = ctx.appointments[handle];
  const current =
    known &&
    (
      await ctx.port.listAppointments({
        patientId: patient.id,
        statuses: ["pending", "confirmed"],
        limit: 50,
      })
    ).find((a) => a.id === known.id);
  if (!current)
    throw new ToolError("Consulta desconhecida ou já encerrada. Use list_my_appointments.");
  return current;
}

async function assertNoOwnClash(ctx: ToolContext, slot: Slot, exceptId?: string) {
  const mine = await ctx.port.listAppointments({
    patientId: requirePatient(ctx).id,
    statuses: ["pending", "confirmed"],
    limit: 50,
  });
  const clash = mine.find(
    (a) => a.id !== exceptId && a.date === slot.date && a.start < slot.end && slot.start < a.end
  );
  if (clash) {
    throw new ToolError(
      `O paciente já tem consulta nesse horário: ${describeSlot(clash, clash.professional.name)}. Avise e ofereça outro horário.`
    );
  }
}

function loadSlot(ctx: ToolContext, handle: string) {
  const slot = ctx.slots[handle];
  if (!slot) throw new ToolError("Horário desconhecido. Use find_slots.");
  return { slot, professionalName: ctx.professionals[handleOf(ctx, slot.professionalId)!].name };
}

const minutesOf = (a: { start: string; end: string }) => toMinutes(a.end) - toMinutes(a.start);

const PROPOSED = "Mostre este resumo e pergunte se pode confirmar.";

const handleOf = (ctx: ToolContext, id: string) =>
  Object.entries(ctx.professionals).find(([, p]) => p.id === id)?.[0];

interface Tool<T extends z.ZodType> {
  description: string;
  input: T;
  run: (ctx: ToolContext, input: z.output<T>) => Promise<unknown>;
}

const tool = <T extends z.ZodType>(t: Tool<T>) => t;

const SLOTS_SHOWN = 50;

/** Why the scheduling system refused, and what to do about it. */
const NOT_DONE: Partial<Record<SchedulingErrorCode, string>> = {
  CONFLICT:
    "o horário acabou de ser ocupado. Busque alternativas com find_slots e ofereça. Uma consulta que seria remarcada continua no horário antigo.",
  INVALID:
    "o paciente já tem outra consulta nesse mesmo horário. Veja list_my_appointments e ofereça outro horário.",
  FORBIDDEN:
    "a clínica não permite isso por aqui (limite de consultas futuras ou prazo para mudar). Use handoff_to_human.",
  NOT_FOUND: "a consulta não foi encontrada. Veja list_my_appointments.",
};

function carryOut(ctx: ToolContext, patientId: string, proposal: Proposal): Promise<Appointment> {
  const { slot, note, appointmentId } = proposal;
  const idempotencyKey = `assistant:${proposal.id}`;
  if (appointmentId && proposal.kind === "cancel") {
    return ctx.port.cancel({ appointmentId, patientId, reason: note, idempotencyKey });
  }
  if (appointmentId) {
    return ctx.port.reschedule({ appointmentId, patientId, ...slot, idempotencyKey });
  }
  return ctx.port.book({ patientId, ...slot, note, idempotencyKey });
}

export const TOOLS = {
  list_professionals: tool({
    description:
      "Lista os profissionais que atendem na clínica, com a especialidade de cada um. Use para escolher o profissional adequado ao que o paciente relatou.",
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
        .describe("Código do profissional (ex.: D1). Omita para buscar em vários"),
      specialty: z
        .string()
        .optional()
        .describe(
          "Especialidade, como veio de list_professionals: busca em todos os profissionais dela. Sem código nem especialidade, busca na clínica toda"
        ),
      starts_from: z.string().optional().describe("Só horários a partir desta hora, HH:mm"),
      starts_before: z.string().optional().describe("Só horários antes desta hora, HH:mm"),
    }),
    run: async (ctx, input) => {
      await loadProfessionals(ctx);
      const professional = input.professional ? ctx.professionals[input.professional] : undefined;
      if (input.professional && !professional) {
        throw new ToolError("Profissional desconhecido. Use list_professionals.");
      }
      const specialists =
        input.specialty && !professional
          ? Object.values(ctx.professionals).filter(
              (p) => p.specialty && sameSpecialty(p.specialty, input.specialty!)
            )
          : null;
      if (specialists?.length === 0) {
        throw new ToolError("A clínica não tem essa especialidade. Use list_professionals.");
      }
      const query = {
        from: input.from,
        to: input.to,
        startsFrom: input.starts_from,
        startsBefore: input.starts_before,
        limit: SLOTS_SHOWN,
      };
      const found = specialists
        ? await findSlotsAmong(ctx.port, specialists, query)
        : await ctx.port.findSlots({ ...query, professionalId: professional?.id });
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
            ? "Há mais horários além destes. Restrinja o período, a hora ou o profissional para vê-los."
            : undefined,
      };
    },
  }),

  list_my_appointments: tool({
    description:
      "Lista as próximas consultas do paciente desta conversa, ou as últimas já passadas.",
    input: z.object({
      past: z.boolean().optional().describe("true para ver as consultas passadas"),
    }),
    run: async (ctx, input) => {
      const patientId = requirePatient(ctx).id;
      if (input.past) {
        const past = await ctx.port.listAppointments({
          patientId,
          from: addDays(ctx.today, -365),
          statuses: ["completed", "cancelled", "no_show"],
          limit: 50,
        });
        return past.slice(-5).map((a) => issueAppointment(ctx, a));
      }
      const appointments = await ctx.port.listAppointments({
        patientId,
        statuses: ["pending", "confirmed", "in_progress"],
        limit: 50,
      });
      return appointments.map((a) => issueAppointment(ctx, a));
    },
  }),

  register_patient: tool({
    description:
      "Cadastra quem está escrevendo de um número sem cadastro. Só chame com o nome completo e a data de nascimento que a própria pessoa informou nesta conversa, e depois que ela aceitar o aviso de privacidade, se houver um.",
    input: z.object({
      full_name: z.string().describe("Nome e sobrenome"),
      date_of_birth: z.string().describe("Data de nascimento, AAAA-MM-DD"),
      accepted_privacy: z
        .boolean()
        .describe("true só se a pessoa respondeu que aceita o aviso de privacidade"),
    }),
    run: async (ctx, input) => {
      if (ctx.patient || Object.keys(ctx.candidates).length) {
        throw new ToolError("Este número já tem cadastro.");
      }
      if (input.full_name.trim().split(/\s+/).length < 2) {
        throw new ToolError("Peça também o sobrenome.");
      }
      const notice = ctx.info.privacyNotice;
      // Nobody can have accepted what they were not sent before their last message
      const sent = notice && ctx.noticeSent?.version === notice.version;
      if (notice && !(sent && input.accepted_privacy && ctx.noticeSent!.turn < ctx.turn)) {
        ctx.noticeDue = !sent;
        throw new ToolError(
          `NÃO cadastrado: falta a pessoa aceitar o aviso de privacidade (${notice.url}). Envie o link e pergunte se ela aceita. Se ela não aceitar, não cadastre: use handoff_to_human.`
        );
      }
      try {
        ctx.patient = await ctx.port.registerPatient({
          name: input.full_name,
          phone: ctx.phone,
          dateOfBirth: input.date_of_birth,
          acceptedPrivacyVersion: notice?.version,
          idempotencyKey: `assistant:register:${ctx.phone}`,
        });
      } catch (err) {
        if (err instanceof SchedulingError && err.code === "INVALID") {
          throw new ToolError("Nome ou data de nascimento inválidos. Confira com a pessoa.");
        }
        throw err;
      }
      return {
        ok: true,
        next: "Continue o atendimento. Não é preciso perguntar os dados de novo.",
      };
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
      requirePatient(ctx);
      const chosen = loadSlot(ctx, input.slot);
      await assertNoOwnClash(ctx, chosen.slot);
      ctx.pending = {
        id: ctx.newId(),
        kind: "book",
        ...chosen,
        note: input.reason?.slice(0, 300),
        turn: ctx.turn,
      };
      return { summary: describeSlot(chosen.slot, chosen.professionalName), next: PROPOSED };
    },
  }),

  propose_reschedule: tool({
    description:
      "Prepara a mudança de uma consulta para outro horário. Ainda NÃO muda. Mostre o horário atual e o novo, e peça a confirmação.",
    input: z.object({
      appointment: z.string().describe("Código da consulta (ex.: A1)"),
      slot: z.string().describe("Código do novo horário vindo de find_slots (ex.: S3)"),
    }),
    run: async (ctx, input) => {
      const appointment = await loadAppointment(ctx, input.appointment);
      const chosen = loadSlot(ctx, input.slot);
      if (minutesOf(chosen.slot) !== minutesOf(appointment)) {
        throw new ToolError(
          "Esta consulta tem duração especial e só a equipe pode remarcar. Use handoff_to_human."
        );
      }
      await assertNoOwnClash(ctx, chosen.slot, appointment.id);
      ctx.pending = {
        id: ctx.newId(),
        kind: "reschedule",
        ...chosen,
        appointmentId: appointment.id,
        turn: ctx.turn,
      };
      return {
        from: describeSlot(appointment, appointment.professional.name),
        to: describeSlot(chosen.slot, chosen.professionalName),
        next: PROPOSED,
      };
    },
  }),

  propose_cancellation: tool({
    description:
      "Prepara o cancelamento de uma consulta. Ainda NÃO cancela. Mostre qual consulta é e peça a confirmação.",
    input: z.object({
      appointment: z.string().describe("Código da consulta (ex.: A1)"),
      reason: z.string().optional().describe("Motivo, se a pessoa disse"),
    }),
    run: async (ctx, input) => {
      const a = await loadAppointment(ctx, input.appointment);
      const { date, start, end, professional } = a;
      ctx.pending = {
        id: ctx.newId(),
        kind: "cancel",
        slot: { professionalId: professional.id, date, start, end },
        professionalName: professional.name,
        appointmentId: a.id,
        note: input.reason?.slice(0, 300),
        turn: ctx.turn,
      };
      return { cancelling: describeSlot(a, professional.name), next: PROPOSED };
    },
  }),

  confirm_proposal: tool({
    description:
      "Efetiva a proposta pendente: agenda, remarca ou cancela. Só chame quando a última mensagem do paciente concordar claramente com o resumo já mostrado.",
    input: z.object({}),
    run: async (ctx) => {
      const patient = requirePatient(ctx);
      const { pending } = ctx;
      if (!pending) throw new ToolError("Não há proposta pendente. Prepare uma primeiro.");
      if (pending.turn >= ctx.turn) {
        throw new ToolError(
          "O paciente ainda não viu este resumo. Mostre-o e espere a resposta antes de confirmar."
        );
      }
      let appointment: Appointment;
      try {
        appointment = await carryOut(ctx, patient.id, pending);
      } catch (err) {
        const problem = err instanceof SchedulingError ? NOT_DONE[err.code] : undefined;
        if (!problem) throw err;
        ctx.pending = null;
        throw new ToolError(`NÃO foi feito: ${problem}`);
      }
      ctx.pending = null;
      ctx.booked = appointment;
      const summary = describeSlot(appointment, appointment.professional.name);
      if (pending.kind === "cancel") {
        ctx.notice = `${patient.name} cancelou pelo WhatsApp: ${summary}.`;
        return { cancelled: summary };
      }
      if (pending.kind === "reschedule") {
        ctx.notice = `${patient.name} remarcou pelo WhatsApp para ${summary}.`;
      }
      return {
        booked: summary,
        status:
          appointment.status === "confirmed"
            ? "Consulta confirmada na agenda."
            : "Solicitação registrada. A clínica ainda vai aprovar: NÃO diga que está confirmada.",
      };
    },
  }),

  confirm_attendance: tool({
    description:
      "Registra que o paciente vai comparecer a uma consulta. Use quando ele responder ao lembrete dizendo que vem.",
    input: z.object({ appointment: z.string().describe("Código da consulta (ex.: A1)") }),
    run: async (ctx, input) => {
      const appointment = await loadAppointment(ctx, input.appointment);
      try {
        await ctx.port.confirmAttendance({
          appointmentId: appointment.id,
          patientId: requirePatient(ctx).id,
          idempotencyKey: `assistant:attendance:${appointment.id}`,
        });
      } catch (err) {
        if (err instanceof SchedulingError && err.code === "FORBIDDEN") {
          throw new ToolError(
            "Só é possível confirmar presença em consulta já aprovada pela clínica e que ainda não terminou."
          );
        }
        throw err;
      }
      return { attending: describeSlot(appointment, appointment.professional.name) };
    },
  }),

  ask_earlier_time: tool({
    description:
      "Anota que o paciente quer ser avisado se surgir um horário antes da consulta dele, ou desfaz esse pedido. Não muda a consulta nem reserva nada: a equipe avisa se um horário liberar. Use quando os horários livres antes da consulta não servirem.",
    input: z.object({
      appointment: z.string().describe("Código da consulta (ex.: A1)"),
      wanted: z.boolean().describe("true para pedir, false para desistir do pedido"),
    }),
    run: async (ctx, input) => {
      const appointment = await loadAppointment(ctx, input.appointment);
      try {
        await ctx.port.askEarlierTime({
          appointmentId: appointment.id,
          patientId: requirePatient(ctx).id,
          wanted: input.wanted,
          idempotencyKey: `assistant:earlier:${ctx.newId()}`,
        });
      } catch (err) {
        if (err instanceof SchedulingError && err.code === "FORBIDDEN") {
          throw new ToolError("Esta consulta não pode mais ser adiantada.");
        }
        throw err;
      }
      return {
        appointment: describeSlot(appointment, appointment.professional.name),
        next: input.wanted
          ? "Anotado. Diga que a equipe avisa por aqui se surgir um horário antes, que não é garantido, e que a consulta continua marcada como está."
          : "Pedido desfeito. A consulta continua marcada como está.",
      };
    },
  }),

  handoff_to_human: tool({
    description:
      "Passa a conversa para a equipe da clínica. Use para o que as outras ferramentas não resolvem, urgência, dúvida clínica, valores e convênios, reclamação, ou se a pessoa pedir um atendente. Depois de chamar, avise que a equipe vai continuar por aqui.",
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

/** Tools that only exist where the scheduling system can do it. */
const NEEDS: Partial<
  Record<string, "reschedule" | "cancel" | "confirmAttendance" | "registerPatient" | "earlierTime">
> = {
  propose_reschedule: "reschedule",
  propose_cancellation: "cancel",
  confirm_attendance: "confirmAttendance",
  register_patient: "registerPatient",
  ask_earlier_time: "earlierTime",
};
const isAvailable = (info: SchedulingInfo, name: string) => {
  const needed = NEEDS[name];
  return !needed || Boolean(info.capabilities[needed]);
};

export const toolsFor = (info: SchedulingInfo) =>
  TOOL_DEFINITIONS.filter(({ name }) => isAvailable(info, name));

export async function runTool(
  ctx: ToolContext,
  name: string,
  rawInput: unknown
): Promise<{ content: string; isError: boolean }> {
  try {
    if (!Object.hasOwn(TOOLS, name) || !isAvailable(ctx.info, name))
      throw new ToolError(`Ferramenta desconhecida: ${name}`);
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
