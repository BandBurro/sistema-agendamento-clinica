/** @jest-environment node */
/**
 * Package B from both ends: our client for a customer's system talks to our own
 * server of the same contract, and signed events become messages. Needs
 * TEST_DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/v1/[...path]/route";
import { POST as receiveEvent } from "@/app/api/v1/events/route";
import { createRestConnector } from "@/connectors/rest";
import { addDays, clinicToday, isNationalHoliday, mondayOf, toInstant } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { sign } from "@/lib/secrets";

jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

let MONDAY = addDays(mondayOf(clinicToday()), 7);
while (isNationalHoliday(MONDAY)) MONDAY = addDays(MONDAY, 7);
const newPhone = () => `+55119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const original = process.env;
const network = jest.fn();

/** Delivers a request to our own route handler, as the network would. */
async function deliver(url: string, init: RequestInit) {
  const { method, headers, body } = init;
  const req = new NextRequest(url, { method, headers, body });
  const path = new URL(url).pathname.replace("/api/v1/", "").split("/").map(decodeURIComponent);
  return (init.method === "GET" ? GET : POST)(req, { params: Promise.resolve({ path }) });
}

beforeEach(() => {
  process.env = {
    ...original,
    SCHEDULING_SERVER_KEY: "server-key",
    SCHEDULING_EVENTS_SECRET: "events-secret",
  };
  network.mockReset().mockImplementation(deliver);
  global.fetch = network;
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(async () => {
  process.env = original;
  await prisma.$disconnect();
});

const remote = (key = "server-key") =>
  createRestConnector({ url: "https://agenda.test/api/v1/", key });

(process.env.TEST_DATABASE_URL ? describe : describe.skip)(
  "the customer's system over HTTP",
  () => {
    async function setup() {
      const dentist = await prisma.dentist.create({
        data: {
          specialty: "Geral",
          workingHours: [{ day: "MONDAY", start: "08:00", end: "12:00" }],
          user: { create: { name: "Dra. Ana", role: "DENTIST" } },
        },
      });
      const phone = newPhone();
      const patient = await remote().registerPatient({
        name: "Bia Lima",
        phone,
        dateOfBirth: "1992-03-04",
        idempotencyKey: randomUUID(),
      });
      const at = (start: string, end: string) => ({
        professionalId: dentist.id,
        date: MONDAY,
        start,
        end,
        idempotencyKey: randomUUID(),
      });
      return { dentist, phone, patient, at };
    }

    it("does everything the assistant needs", async () => {
      const { dentist, phone, patient, at } = await setup();
      const port = remote();
      expect((await port.describe()).capabilities.cancel).toBe(true);
      expect(await port.findPatientsByPhone({ phone })).toEqual([patient]);
      expect((await port.listProfessionals()).map((p) => p.id)).toContain(dentist.id);

      const slots = () =>
        port.findSlots({ professionalId: dentist.id, from: MONDAY, to: MONDAY, limit: 2 });
      expect((await slots()).map((s) => s.start)).toEqual(["08:00", "09:00"]);
      const booked = await port.book({ patientId: patient.id, ...at("08:00", "09:00") });
      expect((await slots()).map((s) => s.start)).toEqual(["09:00", "10:00"]);

      const own = { appointmentId: booked.id, patientId: patient.id, idempotencyKey: randomUUID() };
      expect((await port.confirmAttendance(own)).attendanceConfirmed).toBe(true);
      expect((await port.askEarlierTime({ ...own, wanted: true })).id).toBe(booked.id);
      await port.askEarlierTime({ ...own, wanted: false });
      expect(await port.reschedule({ ...own, ...at("10:00", "11:00") })).toMatchObject({
        id: booked.id,
        start: "10:00",
      });
      const list = await port.listAppointments({
        patientId: patient.id,
        statuses: ["pending", "confirmed"],
      });
      expect(list).toHaveLength(1);
      expect((await port.cancel(own)).status).toBe("cancelled");
    });

    it("passes refusals on with their reason", async () => {
      const { patient, at } = await setup();
      const { id } = await remote().book({ patientId: patient.id, ...at("08:00", "09:00") });
      const other = (await setup()).patient.id;
      await expect(
        remote().book({ patientId: other, ...at("08:00", "09:00") })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        remote().cancel({ appointmentId: id, patientId: other, idempotencyKey: randomUUID() })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("books once when the answer is lost on the way back", async () => {
      const { patient, at } = await setup();
      network.mockImplementationOnce(async (url, init) => {
        await deliver(url, init);
        throw new Error("connection lost");
      });
      await remote().book({ patientId: patient.id, ...at("08:00", "09:00") });
      expect(await prisma.appointment.count({ where: { patientId: patient.id } })).toBe(1);
    });

    it("refuses a wrong key, and is off without one", async () => {
      await expect(remote("guess").listProfessionals()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      delete process.env.SCHEDULING_SERVER_KEY;
      await expect(remote().listProfessionals()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("never puts a phone number in an address", async () => {
      const phone = newPhone();
      await remote().findPatientsByPhone({ phone });
      expect(network.mock.calls[0][0]).not.toContain(phone.slice(3));
    });

    describe("events", () => {
      const start = Date.now();
      const event = (id: string, extra: object = {}, appointment: object = {}) => ({
        id: randomUUID(),
        type: "appointment.confirmed",
        occurredAt: new Date(start).toISOString(),
        actor: "staff",
        previousStatus: "pending",
        appointment: {
          id,
          professional: { id: "p1", name: "Dra. Ana", specialty: null },
          date: MONDAY,
          start: "09:00",
          end: "10:00",
          status: "confirmed",
          attendanceConfirmed: false,
          patient: { id: "c1", name: "Bia", phone: "+5511987654321" },
          ...appointment,
        },
        ...extra,
      });
      const send = (body: object, signature?: string) => {
        const text = JSON.stringify(body);
        const seconds = Math.floor(Date.now() / 1000);
        return receiveEvent(
          new NextRequest("http://localhost/api/v1/events", {
            method: "POST",
            body: text,
            headers: { "x-signature": signature ?? sign(text, "events-secret", seconds) },
          })
        );
      };
      const waiting = (externalId: string) =>
        prisma.notification.findMany({
          where: { externalId, status: "PENDING" },
          orderBy: { nextAttemptAt: "asc" },
        });
      const applied = async (body: object) => (await (await send(body)).json()).applied;
      const later = (ms: number) => ({ occurredAt: new Date(start + ms).toISOString() });

      it("queues a confirmation now and a reminder the day before", async () => {
        const id = randomUUID();
        expect(await applied(event(id))).toBe(true);
        const [news, reminder] = await waiting(id);
        expect(news.message).toContain("confirmada");
        expect(reminder).toMatchObject({
          phone: "5511987654321",
          nextAttemptAt: toInstant(addDays(MONDAY, -1), "08:00"),
          expiresAt: toInstant(MONDAY, "09:00"),
        });
      });

      it("ignores repeated and late events", async () => {
        const id = randomUUID();
        const first = event(id);
        await send(first);
        expect(await applied(first)).toBe(false);
        const cancelled = { type: "appointment.cancelled", ...later(2000) };
        expect(await applied(event(id, cancelled, { status: "cancelled" }))).toBe(true);
        // Confirmed before it was cancelled, but heard about afterwards
        expect(await applied(event(id, later(1000)))).toBe(false);
        const left = await waiting(id);
        expect(left).toHaveLength(1);
        expect(left[0].message).toContain("cancelada");
      });

      it("does not repeat what the assistant already said, but still reminds", async () => {
        const id = randomUUID();
        await send(event(id, { actor: "assistant" }));
        const left = await waiting(id);
        expect(left).toHaveLength(1);
        expect(left[0].message).toContain("Lembrete");
      });

      it("refuses forged, old and malformed events", async () => {
        const id = randomUUID();
        const text = JSON.stringify(event(id));
        const now = Math.floor(Date.now() / 1000);
        for (const signature of [
          "",
          "t=1,v1=00",
          sign(text, "guess", now),
          sign(text, "events-secret", now - 600),
        ]) {
          expect((await send(JSON.parse(text), signature)).status).toBe(401);
        }
        expect((await send({ type: "appointment.exploded" })).status).toBe(422);
        expect(await waiting(id)).toHaveLength(0);
      });
    });
  }
);

describe("a misbehaving customer system", () => {
  const answer = (body: unknown, status = 200) =>
    network.mockImplementation(async () => Response.json(body as object, { status }));

  it.each([
    ["down", () => network.mockRejectedValue(new Error("refused"))],
    ["failing", () => answer({ oops: true }, 500)],
    ["not following the contract", () => answer([{ id: "x" }])],
    ["answering for another patient", () => answer([{ ...APPOINTMENT, patientId: "other" }])],
  ])("%s counts as unavailable", async (_, arrange) => {
    arrange();
    await expect(remote().listAppointments({ patientId: "c1" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
  });

  it("must use https", () => {
    expect(() => createRestConnector({ url: "http://agenda.test/v1", key: "k" })).toThrow("https");
  });
});

const APPOINTMENT = {
  id: "a1",
  patientId: "c1",
  professional: { id: "p1", name: "Dra. Ana", specialty: null },
  date: "2027-01-11",
  start: "09:00",
  end: "10:00",
  status: "confirmed",
  attendanceConfirmed: false,
};
