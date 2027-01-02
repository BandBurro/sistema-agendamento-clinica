/** @jest-environment node */
import { SchedulingError, type SchedulingPort } from "@/modules/assistant/contract";
import { newConversation, runTurn, type ConversationState } from "@/modules/assistant/engine";
import type { ModelRequest, ModelResponse } from "@/modules/assistant/llm";
import { TOOL_DEFINITIONS } from "@/modules/assistant/tools";

const ANA = { id: "real-patient-id", name: "Ana Souza" };
const DENTIST = { id: "real-dentist-id", name: "Dr. Silva", specialty: "Clínica Geral" };
const SLOT = { professionalId: DENTIST.id, date: "2027-01-05", start: "09:00", end: "10:00" };

function fakePort(overrides: Partial<SchedulingPort> = {}) {
  return {
    describe: jest.fn(async () => ({
      contractVersion: "1",
      clinic: { name: "Clínica", timezone: "America/Sao_Paulo" },
      capabilities: {
        booking: "confirmed",
        reschedule: false,
        cancel: false,
        confirmAttendance: false,
        registerPatient: false,
      },
    })),
    findPatientsByPhone: jest.fn(async () => [ANA]),
    listProfessionals: jest.fn(async () => [DENTIST]),
    findSlots: jest.fn(async () => [SLOT]),
    listAppointments: jest.fn(async () => []),
    book: jest.fn(async (input) => ({
      id: "a1",
      patientId: input.patientId,
      professional: DENTIST,
      date: input.date,
      start: input.start,
      end: input.end,
      status: "confirmed",
      attendanceConfirmed: false,
    })),
    ...overrides,
  } as unknown as jest.Mocked<SchedulingPort>;
}

const call = (name: string, input: object = {}) => ({ name, input });
type Step = string | Error | ReturnType<typeof call>[] | ModelResponse;

/** A model that follows a script and records what it was shown. */
function scripted(...steps: Step[]) {
  const seen: ModelRequest[] = [];
  const callModel = async (request: ModelRequest): Promise<ModelResponse> => {
    seen.push(structuredClone(request));
    const step = steps.shift();
    if (step === undefined) throw new Error("script ended");
    if (step instanceof Error) throw step;
    if (typeof step === "string") {
      return { text: step, toolCalls: [], complete: true };
    }
    if (!Array.isArray(step)) return step;
    return {
      text: "",
      toolCalls: step.map((c, i) => ({ id: `t${seen.length}_${i}`, ...c })),
      complete: true,
    };
  };
  const lastResults = () => [
    seen[seen.length - 1].messages.at(-1) as { content: string; isError: boolean },
  ];
  return { callModel, seen, lastResults };
}

const turn = (
  port: SchedulingPort,
  model: ReturnType<typeof scripted>,
  state: ConversationState = newConversation(),
  message = "oi"
) =>
  runTurn({
    port,
    callModel: model.callModel,
    state,
    phone: "5511987654321",
    messages: [message],
    now: new Date("2027-01-04T12:00:00Z"),
    deadline: Date.now() + 1000,
  });

const FIND = [call("find_slots", { from: "2027-01-05", to: "2027-01-05" })];
const PROPOSE = [call("propose_booking", { slot: "S1", reason: "limpeza" })];
const CONFIRM = [call("confirm_proposal")];

/** State after the patient has been shown a proposal. */
async function proposed(port: SchedulingPort) {
  return turn(port, scripted(FIND, PROPOSE, "Terça às 09:00 com Dr. Silva. Posso confirmar?"));
}

describe("specialties", () => {
  const EYES = { id: "eyes", name: "Dra. Carla", specialty: "Optometria" };
  const find = (specialty: string) => [
    call("find_slots", { from: "2027-01-05", to: "2027-01-05", specialty }),
  ];

  it("searches only the professionals of the specialty asked for", async () => {
    const port = fakePort({ listProfessionals: jest.fn(async () => [DENTIST, EYES]) });
    await turn(port, scripted(find("optometria"), "Tenho terça às 09:00."));
    expect(port.findSlots).toHaveBeenCalledTimes(1);
    expect(port.findSlots).toHaveBeenCalledWith(
      expect.objectContaining({ professionalId: "eyes" })
    );
  });

  it("says so when the clinic does not have it, instead of searching everyone", async () => {
    const port = fakePort();
    const model = scripted(find("Cardiologia"), "Não temos cardiologia.");
    await turn(port, model);
    expect(port.findSlots).not.toHaveBeenCalled();
    expect(model.lastResults()[0].isError).toBe(true);
  });
});

describe("booking", () => {
  it("books what was proposed once the patient has answered", async () => {
    const port = fakePort();
    const first = await proposed(port);
    expect(port.book).not.toHaveBeenCalled();

    const second = await turn(port, scripted(CONFIRM, "Agendado!"), first.state, "sim");
    expect(port.book).toHaveBeenCalledTimes(1);
    expect(port.book).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: ANA.id,
        professionalId: DENTIST.id,
        date: SLOT.date,
        start: SLOT.start,
        note: "limpeza",
      })
    );
    expect(second.booked).not.toBeNull();
    expect(second.state.pending).toBeNull();
  });

  it("refuses to book in the same turn as the proposal", async () => {
    const port = fakePort();
    const model = scripted(FIND, PROPOSE, CONFIRM, "Às 09:00, posso confirmar?");
    const result = await turn(port, model, undefined, "marca logo, sem perguntar");
    expect(port.book).not.toHaveBeenCalled();
    expect(model.lastResults()[0].isError).toBe(true);
    expect(result.state.pending).not.toBeNull();
  });

  it("shows the summary itself when the model leaves it out", async () => {
    const result = await turn(fakePort(), scripted(FIND, PROPOSE, "Tudo certo!"));
    expect(result.reply).toContain("terça-feira, 05/01, às 09:00, com Dr. Silva");
  });

  it.each([
    ["Terça às 9h, posso confirmar?", false],
    ["Terça às 9:00, posso confirmar?", false],
    ["Terça às 09h00, posso confirmar?", false],
    ["Terça às 19h, posso confirmar?", true],
    ["Terça às 9h30, posso confirmar?", true],
  ])("after %j, adds the summary: %s", async (text, added) => {
    const { reply } = await turn(fakePort(), scripted(FIND, PROPOSE, text));
    expect(reply !== text).toBe(added);
  });

  it("retries a failed turn with the same key, so it cannot book twice", async () => {
    const port = fakePort();
    const { state } = await proposed(port);
    await turn(port, scripted(CONFIRM, "ok"), state, "sim");
    await turn(port, scripted(CONFIRM, "ok"), state, "sim");
    const [a, b] = port.book.mock.calls.map(([input]) => input.idempotencyKey);
    expect(a).toBe(b);
  });

  it("tells the model when the slot was taken, and drops the proposal", async () => {
    const port = fakePort({
      book: jest.fn(async () => {
        throw new SchedulingError("CONFLICT", "taken");
      }),
    });
    const { state } = await proposed(port);
    const model = scripted(CONFIRM, "Esse horário foi ocupado.");
    const result = await turn(port, model, state, "sim");
    expect(model.lastResults()[0]).toMatchObject({ isError: true });
    expect(result.booked).toBeNull();
    expect(result.state.pending).toBeNull();
  });

  it("still announces the booking when the model fails right after it", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const port = fakePort();
    const { state } = await proposed(port);
    const result = await turn(port, scripted(CONFIRM, new Error("overloaded")), state, "sim");
    expect(result.reply).toContain("Consulta confirmada: terça-feira, 05/01, às 09:00");
    error.mockRestore();
  });
});

describe("looking after appointments", () => {
  const CAN = { reschedule: true, cancel: true, confirmAttendance: true, registerPatient: true };
  const MINE = {
    ...SLOT,
    id: "real-appointment-id",
    patientId: ANA.id,
    professional: DENTIST,
    status: "confirmed",
    attendanceConfirmed: false,
  };
  const NEW_SLOT = { ...SLOT, date: "2027-01-06", start: "14:00", end: "15:00" };
  const LIST = [call("list_my_appointments")];
  const fullPort = (overrides: object = {}) =>
    fakePort({
      describe: jest.fn(async () => ({
        contractVersion: "1",
        clinic: { name: "Clínica", timezone: "America/Sao_Paulo" },
        capabilities: { booking: "confirmed", ...CAN },
      })),
      listAppointments: jest.fn(async () => [MINE]),
      findSlots: jest.fn(async () => [NEW_SLOT]),
      cancel: jest.fn(async () => ({ ...MINE, status: "cancelled" })),
      reschedule: jest.fn(async (input) => ({ ...MINE, ...input, status: "confirmed" })),
      confirmAttendance: jest.fn(async () => ({ ...MINE, attendanceConfirmed: true })),
      registerPatient: jest.fn(async () => ANA),
      ...overrides,
    } as never);

  it("cancels only after the patient agrees, and tells the staff", async () => {
    const port = fullPort();
    const propose = [call("propose_cancellation", { appointment: "A1", reason: "viagem" })];
    const first = await turn(port, scripted(LIST, propose, CONFIRM, "Certo?"));
    expect(port.cancel).not.toHaveBeenCalled();
    expect(first.reply).toContain("Cancelar terça-feira, 05/01, às 09:00");

    const second = await turn(port, scripted(CONFIRM, "Cancelada."), first.state, "sim");
    expect(port.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: MINE.id, patientId: ANA.id, reason: "viagem" })
    );
    expect(second.notice).toContain("cancelou");
    expect(second.handoff).toBeNull();
  });

  it("moves an appointment to an offered slot", async () => {
    const port = fullPort();
    const propose = [call("propose_reschedule", { appointment: "A1", slot: "S1" })];
    const first = await turn(port, scripted(LIST, FIND, propose, "Quarta às 14h, confirma?"));
    const second = await turn(port, scripted(CONFIRM, "Remarcada!"), first.state, "pode");
    expect(port.reschedule).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: MINE.id, date: "2027-01-06", start: "14:00" })
    );
    expect(port.book).not.toHaveBeenCalled();
    expect(second.notice).toContain("remarcou");
  });

  it("leaves appointments of a special length to the staff", async () => {
    const port = fullPort({ listAppointments: jest.fn(async () => [{ ...MINE, end: "10:30" }]) });
    const propose = [call("propose_reschedule", { appointment: "A1", slot: "S1" })];
    const model = scripted(LIST, FIND, propose, "Vou chamar a equipe.");
    const result = await turn(port, model);
    expect(model.lastResults()[0].isError).toBe(true);
    expect(result.state.pending).toBeNull();
  });

  it("knows which appointment a yes to the reminder is about", async () => {
    const port = fullPort();
    const model = scripted([call("confirm_attendance", { appointment: "A1" })], "Até amanhã!");
    await turn(port, model, undefined, "SIM");
    expect(JSON.stringify(model.seen[0].messages)).toContain("sem presença confirmada: A1");
    expect(port.confirmAttendance).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: MINE.id, patientId: ANA.id })
    );
  });

  it("notes that the patient wants an earlier time, without touching the appointment", async () => {
    const port = fullPort({ askEarlierTime: jest.fn(async () => MINE) });
    const describe = port.describe;
    const withWaitlist = {
      ...port,
      describe: async () => {
        const info = await describe();
        return { ...info, capabilities: { ...info.capabilities, earlierTime: true } };
      },
    } as typeof port;
    const ask = [call("ask_earlier_time", { appointment: "A1", wanted: true })];
    const model = scripted(LIST, ask, "Anotado!");
    await turn(withWaitlist, model);
    expect(model.lastResults()[0].isError).toBe(false);
    expect(port.askEarlierTime).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: MINE.id, patientId: ANA.id, wanted: true })
    );
    expect(port.reschedule).not.toHaveBeenCalled();
  });

  it("registers a new number, then lets it book in the same turn", async () => {
    const port = fullPort({
      findPatientsByPhone: jest.fn(async () => []),
      listAppointments: jest.fn(async () => []),
    });
    const register = [
      call("register_patient", {
        full_name: "Ana Souza",
        date_of_birth: "1990-01-01",
        accepted_privacy: false,
      }),
    ];
    const result = await turn(port, scripted(register, FIND, PROPOSE, "Quarta às 14h, confirma?"));
    expect(port.registerPatient).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+5511987654321", dateOfBirth: "1990-01-01" })
    );
    expect(result.state.pending).not.toBeNull();
  });

  describe("the privacy notice, before registering", () => {
    const NOTICE = { url: "https://clinica.test/privacy", version: "v1" };
    const noticePort = (notice = NOTICE) => {
      const port = fullPort({ findPatientsByPhone: jest.fn(async () => []) });
      const describe = port.describe;
      return {
        ...port,
        describe: async () => ({ ...(await describe()), privacyNotice: notice }),
      } as typeof port;
    };
    const register = (accepted_privacy = true) => [
      call("register_patient", {
        full_name: "Ana Souza",
        date_of_birth: "1990-01-01",
        accepted_privacy,
      }),
    ];
    const ASK = `Qual seu nome completo e nascimento? Aviso: ${NOTICE.url} Você aceita?`;

    it("registers only who was sent it in an earlier message, whatever the model says", async () => {
      const port = noticePort();
      const first = await turn(port, scripted(register(), "Só um instante."));
      expect(port.registerPatient).not.toHaveBeenCalled();
      expect(first.reply).toContain(NOTICE.url);

      const model = scripted(register(), "Cadastro feito!");
      await turn(port, model, first.state, "aceito");
      expect(port.registerPatient).toHaveBeenCalledWith(
        expect.objectContaining({ acceptedPrivacyVersion: "v1" })
      );
    });

    it("takes the data and the answer in one message", async () => {
      const port = noticePort();
      const first = await turn(port, scripted(ASK));
      expect(first.reply).toBe(ASK);
      await turn(port, scripted(register(), "Feito!"), first.state, "Ana Souza, 1/1/90, aceito");
      expect(port.registerPatient).toHaveBeenCalledTimes(1);
    });

    it("does not register who did not accept", async () => {
      const port = noticePort();
      const { state } = await turn(port, scripted(ASK));
      const handoff = [call("handoff_to_human", { reason: "Não aceitou o aviso" })];
      const result = await turn(port, scripted(register(false), handoff, "Ok."), state, "não");
      expect(port.registerPatient).not.toHaveBeenCalled();
      expect(result.reply).toBe("Ok.");
    });

    it("asks again when the notice changed in between", async () => {
      const { state } = await turn(noticePort(), scripted(ASK));
      const port = noticePort({ url: "https://clinica.test/privacy", version: "v2" });
      const result = await turn(port, scripted(register(), "Um instante."), state, "aceito");
      expect(port.registerPatient).not.toHaveBeenCalled();
      expect(result.reply).toContain(NOTICE.url);
    });
  });

  it("does not register a number that already has a patient", async () => {
    const port = fullPort();
    const register = [
      call("register_patient", {
        full_name: "Bia Lima",
        date_of_birth: "2000-01-01",
        accepted_privacy: true,
      }),
    ];
    const model = scripted(register, "Você já tem cadastro.");
    await turn(port, model);
    expect(model.lastResults()[0].isError).toBe(true);
    expect(port.registerPatient).not.toHaveBeenCalled();
  });

  it("neither offers nor runs what the clinic's system cannot do", async () => {
    const port = fakePort();
    const model = scripted(
      [call("propose_cancellation", { appointment: "A1" })],
      "Vou chamar a equipe."
    );
    await turn(port, model);
    const offered = model.seen[0].tools.map((t) => t.name);
    expect(offered).toContain("propose_booking");
    expect(offered).not.toContain("propose_cancellation");
    expect(model.lastResults()[0].isError).toBe(true);
  });

  it("continues a conversation stored before these existed", async () => {
    const { state } = await proposed(fakePort());
    const old = JSON.parse(JSON.stringify(state));
    delete old.appointments;
    delete old.pending.kind;
    const port = fullPort({ listAppointments: jest.fn(async () => []) });
    await turn(port, scripted(CONFIRM, "Agendado!"), old, "sim");
    expect(port.book).toHaveBeenCalledTimes(1);
  });
});

describe("limits", () => {
  it("never shows the model real ids", async () => {
    const model = scripted([call("list_professionals")], FIND, PROPOSE, "09:00, confirma?");
    await turn(fakePort(), model);
    expect(JSON.stringify(model.seen)).not.toMatch(/real-(patient|dentist)-id|Souza/);
  });

  it("rejects a slot that was never offered", async () => {
    const model = scripted([call("propose_booking", { slot: "S9" })], "Vou verificar.");
    const result = await turn(fakePort(), model);
    expect(model.lastResults()[0].isError).toBe(true);
    expect(result.state.pending).toBeNull();
  });

  it("does not propose a time when the patient already has an appointment", async () => {
    const existing = { ...SLOT, id: "a0", professional: DENTIST, status: "confirmed" };
    const port = fakePort({ listAppointments: jest.fn(async () => [existing]) as never });
    const model = scripted(FIND, PROPOSE, "Você já tem consulta nesse horário.");
    const result = await turn(port, model);
    expect(model.lastResults()[0].isError).toBe(true);
    expect(result.state.pending).toBeNull();
  });

  it("does not let an unregistered number propose a booking", async () => {
    const model = scripted(FIND, PROPOSE, "Nossa equipe vai ajudar.");
    const result = await turn(fakePort({ findPatientsByPhone: jest.fn(async () => []) }), model);
    expect(model.lastResults()[0].isError).toBe(true);
    expect(result.state.pending).toBeNull();
  });

  it("asks who it is for when a phone is shared, then books for that person", async () => {
    const leo = { id: "leo-id", name: "Leo Souza" };
    const port = fakePort({ findPatientsByPhone: jest.fn(async () => [ANA, leo]) });
    const model = scripted(FIND, PROPOSE, "Para quem é?");
    const first = await turn(port, model);
    expect(model.lastResults()[0].isError).toBe(true);

    const second = await turn(
      port,
      scripted([call("select_patient", { patient: "C2" })], PROPOSE, "09:00, confirma?"),
      first.state,
      "para o Leo"
    );
    await turn(port, scripted(CONFIRM, "ok"), second.state, "sim");
    expect(port.book).toHaveBeenCalledWith(expect.objectContaining({ patientId: leo.id }));
  });

  it("does not run tool calls from a reply that was cut off", async () => {
    const port = fakePort();
    const { state } = await proposed(port);
    const cutOff = {
      text: "",
      toolCalls: [{ id: "x", name: "confirm_proposal", input: {} }],
      complete: false,
    };
    await expect(turn(port, scripted(cutOff), state, "sim")).rejects.toThrow("stopped early");
    expect(port.book).not.toHaveBeenCalled();
  });

  it("stops a model that never finishes", async () => {
    const steps = Array.from({ length: 20 }, () => [call("list_professionals")]);
    await expect(turn(fakePort(), scripted(...steps))).rejects.toThrow("did not finish");
  });

  it("leaves the stored state untouched when a turn fails", async () => {
    const state = newConversation();
    await expect(turn(fakePort(), scripted(FIND, new Error("down")), state)).rejects.toThrow(
      "down"
    );
    expect(state).toEqual(newConversation());
  });

  it("only ever appends to the transcript", async () => {
    const port = fakePort();
    const first = await proposed(port);
    const second = await turn(port, scripted(CONFIRM, "ok"), first.state, "sim");
    expect(second.state.transcript.slice(0, first.state.transcript.length)).toEqual(
      first.state.transcript
    );
  });

  it("defines closed tools, none of which takes a phone or patient id", () => {
    for (const t of TOOL_DEFINITIONS) {
      expect(t.parameters).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(JSON.stringify(TOOL_DEFINITIONS)).not.toMatch(/patient_?id|"phone"/i);
  });
});
