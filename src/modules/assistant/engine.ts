/**
 * One conversation turn: the patient's new messages in, one reply out. No
 * database and no WhatsApp here; the caller loads and saves the state.
 */
import { randomUUID } from "node:crypto";
import { toE164 } from "@/lib/phone";
import type { Appointment, Patient, Professional, SchedulingPort, Slot } from "./contract";
import type { CallModel, ModelMessage, ModelResponse } from "./llm";
import { FAILURE_REPLY, HANDOFF_REPLY, systemPrompt, turnContext } from "./prompts";
import {
  describeSlot,
  runTool,
  TOOL_DEFINITIONS,
  type PendingBooking,
  type ToolContext,
} from "./tools";

/** Everything that survives between turns. Plain JSON. */
export interface ConversationState {
  turn: number;
  /** Append-only: some providers reject or re-bill an edited history. */
  transcript: ModelMessage[];
  patient: Patient | null;
  candidates: Record<string, Patient>;
  professionals: Record<string, Professional>;
  slots: Record<string, Slot>;
  slotCount: number;
  pending: PendingBooking | null;
}

export const newConversation = (): ConversationState => ({
  turn: 0,
  transcript: [],
  patient: null,
  candidates: {},
  professionals: {},
  slots: {},
  slotCount: 0,
  pending: null,
});

export interface TurnInput {
  port: SchedulingPort;
  callModel: CallModel;
  state: ConversationState;
  phone: string;
  messages: string[];
  now: Date;
  deadline: number;
}

export interface TurnResult {
  reply: string;
  state: ConversationState;
  booked: Appointment | null;
  /** Set when a person must take over, with the reason for the staff. */
  handoff: string | null;
}

const MAX_MODEL_CALLS = 10;

/** Whether the text gives this time, as "09:00", "9:00", "9h", "9h30" or "9h00". */
function mentionsTime(text: string, time: string): boolean {
  const [hour, minute] = time.split(":");
  const minutes = minute === "00" ? "(?:[:h]00|h(?!\\d))" : `[:h]${minute}`;
  return new RegExp(`(?<!\\d)0?${Number(hour)}${minutes}`, "i").test(text);
}

const announce = (a: Appointment) =>
  `${a.status === "confirmed" ? "Consulta confirmada" : "Solicitação enviada, aguardando aprovação da clínica"}: ${describeSlot(a, a.professional.name)}.`;

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const { port, callModel, now, deadline } = input;
  // Work on a copy: a turn that fails halfway leaves the stored state alone
  const state = structuredClone(input.state);
  state.turn += 1;

  const ctx: ToolContext = {
    ...state,
    port,
    info: await port.describe(),
    newId: randomUUID,
    booked: null,
    handoff: null,
  };

  if (!ctx.patient) {
    const matches = await port.findPatientsByPhone({ phone: toE164(input.phone) });
    ctx.patient = matches.length === 1 ? matches[0] : null;
    ctx.candidates =
      matches.length > 1 ? Object.fromEntries(matches.map((p, i) => [`C${i + 1}`, p])) : {};
  }

  const transcript = state.transcript;
  transcript.push(
    { role: "user", text: input.messages.join("\n") },
    { role: "context", text: turnContext(ctx, now) }
  );

  let reply = "";
  for (let call = 0; ; call++) {
    if (call === MAX_MODEL_CALLS) throw new Error("The model did not finish the turn");
    let response: ModelResponse;
    try {
      response = await callModel({
        system: systemPrompt(ctx.info.clinic.name),
        tools: TOOL_DEFINITIONS,
        messages: transcript,
        deadline,
      });
    } catch (err) {
      // Already on the calendar: tell the patient so instead of apologizing
      if (!ctx.booked) throw err;
      console.error("[assistant] model failed after booking", err);
      reply = announce(ctx.booked);
      transcript.push({ role: "assistant", text: reply, toolCalls: [] });
      break;
    }

    // Cut off or refused: any tool calls in it may be partial, so none may run
    if (!response.complete) throw new Error("The model stopped early");

    const { text, toolCalls, raw } = response;
    transcript.push({ role: "assistant", text, toolCalls, raw });
    if (!toolCalls.length) {
      reply = text.trim();
      break;
    }
    for (const { id, name, input: toolInput } of toolCalls) {
      const result = await runTool(ctx, name, toolInput);
      transcript.push({ role: "tool", callId: id, ...result });
    }
  }

  // The patient must see exactly what they are about to confirm
  if (ctx.pending?.turn === ctx.turn && !mentionsTime(reply, ctx.pending.slot.start)) {
    const summary = describeSlot(ctx.pending.slot, ctx.pending.professionalName);
    reply = `${reply}\n\n*${summary}*\nPosso confirmar?`.trim();
  }
  // Never leave a booking unannounced
  if (!reply && ctx.booked) reply = announce(ctx.booked);
  if (!reply && ctx.handoff) reply = HANDOFF_REPLY;
  if (!reply) throw new Error("The model returned no reply");

  return {
    reply,
    booked: ctx.booked,
    handoff: ctx.handoff,
    state: {
      turn: ctx.turn,
      transcript,
      patient: ctx.patient,
      candidates: ctx.candidates,
      professionals: ctx.professionals,
      slots: ctx.slots,
      slotCount: ctx.slotCount,
      pending: ctx.pending,
    },
  };
}

/** The turn to use when runTurn throws: apologize, hand over, start fresh next time. */
export const failedTurn = (): TurnResult => ({
  reply: FAILURE_REPLY,
  state: newConversation(),
  booked: null,
  handoff: "Falha técnica da assistente. Verifique a conversa e a agenda do paciente.",
});
