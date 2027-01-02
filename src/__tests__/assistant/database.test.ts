/** @jest-environment node */
/**
 * The connector and the conversation store against a real PostgreSQL. Needs
 * TEST_DATABASE_URL, a disposable database with the migrations applied.
 */
const url = process.env.TEST_DATABASE_URL;

import { randomUUID } from "node:crypto";
import { createInternalConnector } from "@/connectors/internal";
import { prisma } from "@/lib/prisma";
import { PRIVACY_VERSION } from "@/lib/privacy-notice";
import { processConversation, receiveMessage } from "@/modules/assistant";
import type { CallModel } from "@/modules/assistant/llm";

const NOW = new Date("2027-01-04T10:00:00Z"); // Monday 07:00 in São Paulo
const MONDAY = "2027-01-04";
const HOURS = [{ day: "MONDAY", start: "08:00", end: "12:00" }];

const connector = (options = {}) =>
  createInternalConnector({
    clinicName: "Clínica",
    slotMinutes: 60,
    booking: "confirmed",
    minNoticeMinutes: 60,
    maxUpcoming: 3,
    now: () => NOW,
    ...options,
  });

const newPhone = () => `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

const user = (role: "PATIENT" | "DENTIST", name: string) => ({
  email: `${randomUUID()}@test.local`,
  name,
  password: "x",
  role,
});

async function newPatient(phone = newPhone(), name = "Ana Souza") {
  const patient = await prisma.patient.create({
    data: {
      phone,
      dateOfBirth: new Date("1990-01-01"),
      user: { create: user("PATIENT", name) },
    },
  });
  return patient.id;
}

async function newDentist(workingHours: object = HOURS) {
  const dentist = await prisma.dentist.create({
    data: {
      specialty: "Clínica Geral",
      workingHours,
      user: { create: user("DENTIST", "Dr. Silva") },
    },
  });
  return dentist.id;
}

const booking = (patientId: string, professionalId: string, extra = {}) => ({
  patientId,
  professionalId,
  date: MONDAY,
  start: "09:00",
  end: "10:00",
  idempotencyKey: randomUUID(),
  ...extra,
});

(url ? describe : describe.skip)("with a database", () => {
  afterAll(() => prisma.$disconnect());

  describe("internal connector", () => {
    it("finds a patient however the phone was typed", async () => {
      const phone = newPhone();
      const masked = `(${phone.slice(2, 4)}) ${phone.slice(4, 9)}-${phone.slice(9)}`;
      const id = await newPatient(masked);
      const withoutNinth = `+55${phone.slice(2, 4)}${phone.slice(5)}`;
      expect(await connector().findPatientsByPhone({ phone: `+${phone}` })).toEqual([
        { id, name: "Ana Souza" },
      ]);
      // Without the ninth digit only a subscriber starting 6-9 is a mobile
      if (/[6-9]/.test(phone[5])) {
        expect(await connector().findPatientsByPhone({ phone: withoutNinth })).toHaveLength(1);
      }
    });

    it("books a free slot, which then stops being offered", async () => {
      const [patient, dentist] = [await newPatient(), await newDentist()];
      const search = { professionalId: dentist, from: MONDAY, to: MONDAY };
      const starts = async () => (await connector().findSlots(search)).map((s) => s.start);
      expect(await starts()).toEqual(["08:00", "09:00", "10:00", "11:00"]);

      const booked = await connector().book(booking(patient, dentist));
      expect(booked).toMatchObject({ status: "confirmed", date: MONDAY, start: "09:00" });
      expect(await starts()).toEqual(["08:00", "10:00", "11:00"]);
      expect(await connector().listAppointments({ patientId: patient })).toHaveLength(1);
    });

    it("lets only one of several simultaneous bookings win", async () => {
      const dentist = await newDentist();
      const patients = await Promise.all([1, 2, 3, 4, 5].map(() => newPatient()));
      const results = await Promise.allSettled(
        patients.map((p) => connector().book(booking(p, dentist)))
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "CONFLICT" });
      }
      expect(await prisma.appointment.count({ where: { dentistId: dentist } })).toBe(1);
    });

    it("returns the same appointment when a booking is retried", async () => {
      const input = booking(await newPatient(), await newDentist());
      const [a, b] = await Promise.all([connector().book(input), connector().book(input)]);
      expect(a.id).toBe(b.id);
    });

    it.each([
      ["outside working hours", { start: "13:00", end: "14:00" }],
      ["off the slot grid", { start: "09:30", end: "10:30" }],
      ["on a day off", { date: "2027-01-05" }],
      ["in the past", { date: "2026-12-28" }],
    ])("refuses a booking %s", async (_, extra) => {
      const input = booking(await newPatient(), await newDentist(), extra);
      await expect(connector().book(input)).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("refuses two appointments at once, and more than the limit, for one patient", async () => {
      const patient = await newPatient();
      const [first, second] = [await newDentist(), await newDentist()];
      await connector().book(booking(patient, first));
      await expect(connector().book(booking(patient, second))).rejects.toMatchObject({
        code: "INVALID",
      });
      const later = booking(patient, second, { start: "10:00", end: "11:00" });
      await expect(connector({ maxUpcoming: 1 }).book(later)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("does not count appointments made by staff towards the limit", async () => {
      const [patient, dentist] = [await newPatient(), await newDentist()];
      const { id } = await connector().book(booking(patient, dentist));
      await prisma.appointment.update({ where: { id }, data: { idempotencyKey: null } });
      const next = booking(patient, dentist, { start: "10:00", end: "11:00" });
      await expect(connector({ maxUpcoming: 1 }).book(next)).resolves.toBeTruthy();
    });

    it("neither offers nor books a closed day", async () => {
      const closed = connector({ closedDates: [MONDAY] });
      const [patient, dentist] = [await newPatient(), await newDentist()];
      const search = { professionalId: dentist, from: MONDAY, to: MONDAY };
      expect(await closed.findSlots(search)).toEqual([]);
      await expect(closed.book(booking(patient, dentist))).rejects.toMatchObject({
        code: "CONFLICT",
      });
    });

    it("creates a request when the clinic approves bookings itself", async () => {
      const input = booking(await newPatient(), await newDentist());
      expect((await connector({ booking: "pending" }).book(input)).status).toBe("pending");
    });

    it("ignores a dentist whose working hours are malformed", async () => {
      const dentist = await newDentist([{ day: "MONDAY", start: "8h", end: null }]);
      const search = { professionalId: dentist, from: MONDAY, to: MONDAY };
      expect(await connector().findSlots(search)).toEqual([]);
    });
  });

  describe("changes by the patient", () => {
    const key = () => randomUUID();
    async function booked(options = {}) {
      const [patientId, dentist] = [await newPatient(), await newDentist()];
      const { id } = await connector(options).book(booking(patientId, dentist));
      return { patientId, dentist, id };
    }
    const starts = async (professionalId: string) =>
      (await connector().findSlots({ professionalId, from: MONDAY, to: MONDAY })).map(
        (s) => s.start
      );
    const to = (start: string, end: string) => ({
      date: MONDAY,
      start,
      end,
      idempotencyKey: key(),
    });

    it("cancels, frees the time, and records who did it", async () => {
      const { patientId, dentist, id } = await booked();
      const cancel = () =>
        connector().cancel({
          appointmentId: id,
          patientId,
          reason: "viagem",
          idempotencyKey: key(),
        });
      expect(await cancel()).toMatchObject({ status: "cancelled" });
      expect(await cancel()).toMatchObject({ status: "cancelled" });
      expect(await starts(dentist)).toContain("09:00");
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.notes).toContain("Cancelada pelo paciente: viagem");
      expect(await prisma.auditLog.count({ where: { entityId: id, action: "update" } })).toBe(1);
    });

    it("moves, frees the old time, and asks for attendance again", async () => {
      const { patientId, dentist, id } = await booked();
      await connector().confirmAttendance({ appointmentId: id, patientId, idempotencyKey: key() });
      const moved = await connector().reschedule({
        appointmentId: id,
        patientId,
        ...to("11:00", "12:00"),
      });
      expect(moved).toMatchObject({ id, start: "11:00", attendanceConfirmed: false });
      expect(await starts(dentist)).toEqual(["08:00", "09:00", "10:00"]);
    });

    it("keeps the old time when the new one is taken", async () => {
      const { patientId, dentist, id } = await booked();
      await connector().book(
        booking(await newPatient(), dentist, { start: "10:00", end: "11:00" })
      );
      const move = connector().reschedule({
        appointmentId: id,
        patientId,
        ...to("10:00", "11:00"),
      });
      await expect(move).rejects.toMatchObject({ code: "CONFLICT" });
      const [mine] = await connector().listAppointments({ patientId });
      expect(mine).toMatchObject({ id, start: "09:00", status: "confirmed" });
    });

    it("gives one free slot to only one of two patients moving at once", async () => {
      const dentist = await newDentist();
      const [a, b] = [await newPatient(), await newPatient()];
      const first = await connector().book(booking(a, dentist, { start: "08:00", end: "09:00" }));
      const second = await connector().book(booking(b, dentist));
      const results = await Promise.allSettled([
        connector().reschedule({ appointmentId: first.id, patientId: a, ...to("11:00", "12:00") }),
        connector().reschedule({ appointmentId: second.id, patientId: b, ...to("11:00", "12:00") }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    });

    it("never touches someone else's appointment", async () => {
      const { id } = await booked();
      const own = { appointmentId: id, patientId: await newPatient(), idempotencyKey: key() };
      for (const attempt of [
        connector().cancel(own),
        connector().confirmAttendance(own),
        connector().reschedule({ ...own, ...to("11:00", "12:00") }),
      ]) {
        await expect(attempt).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(await prisma.appointment.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: "SCHEDULED",
        attendanceConfirmedAt: null,
      });
    });

    it("respects the clinic's notice for changes", async () => {
      const { patientId, id } = await booked(); // 09:00, two hours from now
      const cancel = { appointmentId: id, patientId, idempotencyKey: key() };
      await expect(connector({ changeNoticeMinutes: 180 }).cancel(cancel)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await connector({ changeNoticeMinutes: 60 }).cancel(cancel)).toMatchObject({
        status: "cancelled",
      });
    });

    it("registers a new number once, and finds it afterwards", async () => {
      const phone = `+${newPhone()}`;
      const input = { name: "Bia Lima", phone, dateOfBirth: "1992-03-04", idempotencyKey: key() };
      const [a, b] = await Promise.all([
        connector().registerPatient(input),
        connector().registerPatient(input),
      ]);
      expect(a.id).toBe(b.id);
      expect(await connector().findPatientsByPhone({ phone })).toEqual([a]);
      const other = connector().registerPatient({ ...input, name: "Outra Pessoa" });
      await expect(other).rejects.toMatchObject({ code: "CONFLICT" });
      // Nobody asked this one, so nothing may say they accepted
      expect(await prisma.patient.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
        privacyAcceptedAt: null,
        privacyVia: null,
      });
      const unborn = { ...input, phone: `+${newPhone()}`, dateOfBirth: "2030-01-01" };
      await expect(connector().registerPatient(unborn)).rejects.toMatchObject({ code: "INVALID" });
    });
  });

  it("puts a patient on the waitlist for an earlier time, once, and off it again", async () => {
    const [patientId, dentistId] = [await newPatient(), await newDentist()];
    const { id: appointmentId } = await connector().book(booking(patientId, dentistId));
    const ask = (wanted: boolean, who = patientId) =>
      connector().askEarlierTime({
        appointmentId,
        patientId: who,
        wanted,
        idempotencyKey: randomUUID(),
      });
    const entries = () => prisma.waitlistEntry.count({ where: { appointmentId } });

    await expect(ask(true, await newPatient())).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await ask(true)).toMatchObject({ id: appointmentId, status: "confirmed" });
    await ask(true);
    expect(await entries()).toBe(1);
    await ask(false);
    expect(await entries()).toBe(0);
    const logs = await prisma.auditLog.findMany({
      where: { entity: "waitlist", details: { path: ["patientId"], equals: patientId } },
    });
    expect(logs.map((l) => [l.action, (l.details as { via: string }).via]).sort()).toEqual([
      ["create", "whatsapp"],
      ["delete", "whatsapp"],
    ]);

    await connector().cancel({ appointmentId, patientId, idempotencyKey: randomUUID() });
    await expect(ask(true)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("gives the assistant a notice to send only when the app knows its address", async () => {
    const before = process.env.NEXTAUTH_URL;
    try {
      process.env.NEXTAUTH_URL = "https://clinica.test";
      expect((await connector().describe()).privacyNotice).toEqual({
        url: "https://clinica.test/privacy",
        version: PRIVACY_VERSION,
      });
      delete process.env.NEXTAUTH_URL;
      expect((await connector().describe()).privacyNotice).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.NEXTAUTH_URL;
      else process.env.NEXTAUTH_URL = before;
    }
  });

  it("keeps which privacy notice a new patient accepted over WhatsApp", async () => {
    const { id } = await connector().registerPatient({
      name: "Bia Lima",
      phone: `+${newPhone()}`,
      dateOfBirth: "1992-03-04",
      acceptedPrivacyVersion: "2026-12-31",
      idempotencyKey: randomUUID(),
    });
    expect(await prisma.patient.findUniqueOrThrow({ where: { id } })).toMatchObject({
      privacyAcceptedAt: NOW,
      privacyVersion: "2026-12-31",
      privacyVia: "WHATSAPP",
    });
  });

  describe("conversations", () => {
    const say =
      (text: string): CallModel =>
      async () => ({ text, toolCalls: [], complete: true });

    async function receive(phone: string, text: string | null, id: string = randomUUID()) {
      return receiveMessage({ providerMessageId: id, phone, text });
    }
    const deps = (
      callModel: CallModel,
      send = jest.fn(async (_to: string, _text: string): Promise<string | null> => randomUUID())
    ) => ({
      port: connector(),
      callModel: jest.fn(callModel),
      send,
      staffPhone: "5511000000000",
    });

    it("answers a repeated webhook delivery once", async () => {
      const phone = newPhone();
      const id = randomUUID();
      const conversation = await receive(phone, "Oi", id);
      expect(await receive(phone, "Oi", id)).toBeNull();
      const d = deps(say("Olá!"));
      await processConversation(conversation!, d);
      await processConversation(conversation!, d);
      expect(d.send.mock.calls).toEqual([[phone, "Olá!"]]);
    });

    it("answers messages sent together with one reply, even with several workers", async () => {
      const phone = newPhone();
      const conversation = (await receive(phone, "Oi"))!;
      await receive(phone, "quero marcar");
      const d = deps(say("Claro!"));
      await Promise.all([1, 2, 3].map(() => processConversation(conversation, d)));
      expect(d.send).toHaveBeenCalledTimes(1);
      expect(d.callModel).toHaveBeenCalledTimes(1);
    });

    it("answers a message that arrives while it is thinking", async () => {
      const phone = newPhone();
      const conversation = (await receive(phone, "Oi"))!;
      let first = true;
      const d = deps(async () => {
        if (first) {
          first = false;
          await receive(phone, "tem amanhã?");
          await processConversation(conversation, d); // turned away by the lock
        }
        return { text: "ok", toolCalls: [], complete: true };
      });
      await processConversation(conversation, d);
      expect(d.send).toHaveBeenCalledTimes(2);
    });

    it("hands over after a failure, alerts the staff, and then stays silent", async () => {
      const error = jest.spyOn(console, "error").mockImplementation(() => {});
      const phone = newPhone();
      const conversation = (await receive(phone, "Oi"))!;
      const d = deps(async () => {
        throw new Error("down");
      });
      await processConversation(conversation, d);
      expect(d.send.mock.calls.map(([to]) => to)).toEqual([d.staffPhone, phone]);

      await receive(phone, "alô?");
      await processConversation(conversation, d);
      expect(d.send).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it("obeys PARAR until VOLTAR", async () => {
      const phone = newPhone();
      const conversation = (await receive(phone, "PARAR"))!;
      const d = deps(say("Olá!"));
      await processConversation(conversation, d);
      await receive(phone, "Oi");
      await processConversation(conversation, d);
      expect(d.callModel).not.toHaveBeenCalled();
      await receive(phone, "voltar");
      await processConversation(conversation, d);
      expect(d.send).toHaveBeenCalledTimes(2);
      expect(d.callModel).toHaveBeenCalledTimes(1);
    });

    it("keeps an unsent reply and sends it next time without asking the model again", async () => {
      const phone = newPhone();
      const conversation = (await receive(phone, "Oi"))!;
      const send = jest.fn(async (_to: string, _text: string): Promise<string | null> => {
        throw new Error("Evolution is down");
      });
      const d = deps(say("Olá!"), send);
      await expect(processConversation(conversation, d)).rejects.toThrow("Evolution is down");
      send.mockImplementation(async () => "sent-id" + randomUUID());
      await processConversation(conversation, d);
      expect(send).toHaveBeenLastCalledWith(phone, "Olá!");
      expect(d.callModel).toHaveBeenCalledTimes(1);
    });
  });
});
