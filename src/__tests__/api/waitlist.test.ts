/** @jest-environment node */
/** The waitlist against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomInt, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { DELETE as leave, POST as join } from "@/app/api/portal/appointments/[id]/waitlist/route";
import { POST as book } from "@/app/api/waitlist/[id]/book/route";
import { POST as offer } from "@/app/api/waitlist/[id]/offer/route";
import { DELETE as remove } from "@/app/api/waitlist/[id]/route";
import { GET as list, POST as add } from "@/app/api/waitlist/route";
import { auth } from "@/auth";
import type { AppointmentStatus } from "@/generated/prisma/client";
import {
  addDays,
  clinicToday,
  dateFromDb,
  dateToDb,
  isNationalHoliday,
  timeFromDb,
  timeToDb,
  weekdayOf,
} from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { receiveMessage } from "@/modules/assistant";
import { anonymizePatient, exportPatient } from "@/modules/patients/privacy";
import { deliverNotifications } from "@/services/notification";
import { answerOffer, type WaitlistItem } from "@/modules/waitlist";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

let MONDAY = addDays(clinicToday(), 2);
while (weekdayOf(MONDAY) !== "MONDAY" || isNationalHoliday(MONDAY)) MONDAY = addDays(MONDAY, 1);
let NEXT = addDays(MONDAY, 7);
while (isNationalHoliday(NEXT)) NEXT = addDays(NEXT, 7);

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const req = (body: object = {}) =>
  new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("waitlist", () => {
  const original = process.env;
  let specialty: string;
  let dentist: { id: string };

  const newDentist = () =>
    prisma.dentist.create({
      data: {
        specialty,
        workingHours: [{ day: "MONDAY", start: "08:00", end: "10:00" }],
        user: {
          create: { name: "Dra. Ana", email: `${randomUUID()}@test.local`, role: "DENTIST" },
        },
      },
    });
  const newPatient = () =>
    prisma.patient.create({
      data: {
        // Mobile numbers go on with 6 to 9 after the ninth digit
        phone: `551198${String(randomInt(1e7)).padStart(7, "0")}`,
        dateOfBirth: dateToDb("1990-01-01"),
        user: { create: { name: "Camila Ferreira", role: "PATIENT" } },
      },
    });
  const appointment = (
    patientId: string,
    date: string,
    start: string,
    status: AppointmentStatus = "SCHEDULED"
  ) =>
    prisma.appointment.create({
      data: {
        patientId,
        dentistId: dentist.id,
        date: dateToDb(date),
        startTime: timeToDb(start),
        endTime: timeToDb(
          `${start.slice(0, 2)}:59`.replace("08:59", "09:00").replace("09:59", "10:00")
        ),
        status,
      },
    });
  const mine = async (patientId: string): Promise<WaitlistItem | undefined> => {
    const { id } = (await prisma.waitlistEntry.findFirst({ where: { patientId } })) ?? {};
    return (await (await list()).json()).find((i: WaitlistItem) => i.id === id);
  };
  const slot = (start: string, date = MONDAY) => ({ professionalId: dentist.id, date, start });

  beforeEach(async () => {
    process.env = {
      ...original,
      EVOLUTION_API_URL: "http://evolution.test",
      EVOLUTION_API_KEY: "key",
      ASSISTANT_SLOT_MINUTES: "60",
    };
    as("RECEPTIONIST");
    specialty = `Geral ${randomUUID()}`;
    dentist = await newDentist();
  });
  afterEach(async () => {
    process.env = original;
    // Only this file's: others run at the same time
    await prisma.waitlistEntry.deleteMany({ where: { specialty } });
  });
  afterAll(() => prisma.$disconnect());

  it("offers a time once it frees up, and only ones before the current appointment", async () => {
    const [waiting, other] = [await newPatient(), await newPatient()];
    const taken = await appointment(other.id, MONDAY, "08:00");
    await appointment(other.id, MONDAY, "09:00");
    const own = await appointment(waiting.id, NEXT, "08:00");
    expect((await add(req({ appointmentId: own.id }))).status).toBe(201);
    expect((await mine(waiting.id))?.choices).toEqual([]);

    await prisma.appointment.update({ where: { id: taken.id }, data: { status: "CANCELLED" } });
    expect((await mine(waiting.id))?.choices).toEqual([
      expect.objectContaining({ date: MONDAY, start: "08:00", professional: "Dra. Ana" }),
    ]);
  });

  it("brings the appointment forward, tells the patient and leaves the list", async () => {
    const patient = await newPatient();
    const own = await appointment(patient.id, NEXT, "09:00", "REQUESTED");
    const { id } = await (await add(req({ appointmentId: own.id }))).json();
    expect((await book(req(slot("08:00")), params(id))).status).toBe(200);

    const moved = await prisma.appointment.findUniqueOrThrow({ where: { id: own.id } });
    expect([
      dateFromDb(moved.date),
      timeFromDb(moved.startTime),
      timeFromDb(moved.endTime),
    ]).toEqual([MONDAY, "08:00", "09:00"]);
    expect(moved.status).toBe("SCHEDULED");
    expect(await prisma.notification.count({ where: { appointmentId: own.id } })).toBe(1);
    expect(await mine(patient.id)).toBeUndefined();
    expect((await book(req(slot("09:00")), params(id))).status).toBe(404);
  });

  it("books someone without an appointment with anyone in the specialty", async () => {
    const patient = await newPatient();
    await newDentist();
    const body = { patientId: patient.id, specialty: specialty.toUpperCase() };
    const { id } = await (await add(req(body))).json();
    const choices = (await mine(patient.id))!.choices;
    expect(new Set(choices.map((c) => c.professionalId)).size).toBe(2);
    expect((await book(req(choices[0]), params(id))).status).toBe(200);
    expect(await prisma.appointment.count({ where: { patientId: patient.id } })).toBe(1);
  });

  it("leaves out times when the patient is busy, or too short for the appointment", async () => {
    const patient = await newPatient();
    const own = await appointment(patient.id, NEXT, "08:00");
    await add(req({ appointmentId: own.id }));
    const starts = async () =>
      (await mine(patient.id))!.choices.filter((c) => c.date === MONDAY).map((c) => c.start);
    expect(await starts()).toEqual(["08:00", "09:00"]);

    const elsewhere = await newDentist();
    await prisma.appointment.create({
      data: {
        patientId: patient.id,
        dentistId: elsewhere.id,
        date: dateToDb(MONDAY),
        startTime: timeToDb("08:30"),
        endTime: timeToDb("09:00"),
      },
    });
    expect(await starts()).toEqual(["09:00"]);

    // Two hours no longer fit in a morning that ends at 10:00
    await prisma.appointment.update({
      where: { id: own.id },
      data: { endTime: timeToDb("10:00") },
    });
    expect(await starts()).toEqual([]);
  });

  it("gives a time to one of two people, never both", async () => {
    const entries = await Promise.all(
      [1, 2].map(async () => {
        const { id: patientId } = await newPatient();
        return (await add(req({ patientId, specialty }))).json();
      })
    );
    const results = await Promise.all(
      entries.map(({ id }) => book(req(slot("08:00")), params(id)))
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    // The one who lost is still waiting
    expect(await prisma.waitlistEntry.count()).toBe(1);
  });

  it("offers over WhatsApp, and hands the reply to staff once", async () => {
    const patient = await newPatient();
    const { id } = await (await add(req({ patientId: patient.id, specialty }))).json();
    expect((await offer(req(slot("08:00")), params(id))).status).toBe(200);
    const message = await prisma.notification.findFirstOrThrow({
      where: { phone: patient.phone },
    });
    expect(message.message).toContain("às 08:00, com Dra. Ana");

    const whatsapp = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({}));
    await deliverNotifications();
    const texts = whatsapp.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text);
    whatsapp.mockRestore();
    expect(texts).toContain(message.message);
    const sent = await prisma.notification.findUniqueOrThrow({ where: { id: message.id } });
    expect(sent.status).toBe("SENT");

    // WhatsApp leaves the ninth digit out for older numbers
    const from = patient.phone.replace(/^(5511)9/, "$1");
    const inbound = { providerMessageId: randomUUID(), phone: from, text: "sim" };
    const conversationId = (await receiveMessage(inbound))!;
    expect(await answerOffer(from, conversationId)).toBe("Camila Ferreira");
    expect(await answerOffer(from, conversationId)).toBeNull();
    const conversation = await prisma.assistantConversation.findUniqueOrThrow({
      where: { id: conversationId },
    });
    expect(conversation.pausedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect((await mine(patient.id))?.answeredAt).toEqual(expect.any(String));
  });

  it("leaves alone messages from someone who got no offer", async () => {
    const patient = await newPatient();
    await add(req({ patientId: patient.id, specialty }));
    expect(await answerOffer(patient.phone, "any")).toBeNull();
  });

  it("does not offer a taken time, or write to someone who asked to stop", async () => {
    const patient = await newPatient();
    const { id } = await (await add(req({ patientId: patient.id, specialty }))).json();
    expect((await offer(req(slot("07:00")), params(id))).status).toBe(409);
    await prisma.assistantConversation.create({
      data: { phone: patient.phone, pausedUntil: new Date("9999-01-01T00:00:00Z") },
    });
    expect((await offer(req(slot("08:00")), params(id))).status).toBe(409);
    expect(await prisma.notification.count({ where: { phone: patient.phone } })).toBe(0);
  });

  it("lets patients wait only for their own appointments", async () => {
    const [patient, other] = [await newPatient(), await newPatient()];
    const own = await appointment(patient.id, NEXT, "08:00");
    as("PATIENT", other.userId);
    expect((await join(req(), params(own.id))).status).toBe(404);
    expect((await list()).status).toBe(403);
    as("PATIENT", patient.userId);
    expect((await join(req(), params(own.id))).status).toBe(200);
    expect((await join(req(), params(own.id))).status).toBe(200);
    as("PATIENT", other.userId);
    await leave(req(), params(own.id));
    expect(await prisma.waitlistEntry.count()).toBe(1);
    as("PATIENT", patient.userId);
    await leave(req(), params(own.id));
    expect(await prisma.waitlistEntry.count()).toBe(0);
  });

  it("drops out of sight when the appointment ends or the last useful day passes", async () => {
    const [first, second] = [await newPatient(), await newPatient()];
    const own = await appointment(first.id, NEXT, "08:00");
    await add(req({ appointmentId: own.id }));
    await prisma.appointment.update({ where: { id: own.id }, data: { status: "CANCELLED" } });
    expect(await mine(first.id)).toBeUndefined();
    expect((await add(req({ appointmentId: own.id }))).status).toBe(201);
    await add(req({ patientId: second.id, specialty, until: addDays(clinicToday(), -1) }));
    expect(await mine(second.id)).toBeUndefined();
  });

  it("removes entries by hand, and with the patient's data", async () => {
    const patient = await newPatient();
    const body = { patientId: patient.id, specialty };
    const { id } = await (await add(req(body))).json();
    expect((await remove(req(), params(id))).status).toBe(200);
    expect((await remove(req(), params(id))).status).toBe(404);
    await add(req(body));
    const { id: second } = (await mine(patient.id))!;
    await offer(req(slot("08:00")), params(second));
    // Known even after the patient changes number
    await prisma.patient.update({ where: { id: patient.id }, data: { phone: "5511970000000" } });
    const copy = await exportPatient(patient.id);
    expect(copy?.waitlist).toHaveLength(1);
    expect(copy?.otherMessages).toHaveLength(1);
    expect(await anonymizePatient(patient.id, "staff")).toBe("done");
    expect(await prisma.notification.count({ where: { phone: patient.phone } })).toBe(0);
    expect(await prisma.notification.findFirst({ where: { patientId: patient.id } })).toMatchObject(
      { phone: null, message: "", status: "SKIPPED" }
    );
    expect(await prisma.waitlistEntry.count()).toBe(0);
    expect((await add(req(body))).status).toBe(404);
  });

  it("refuses to bring forward an appointment that has started", async () => {
    const own = await appointment((await newPatient()).id, clinicToday(), "00:00");
    expect((await add(req({ appointmentId: own.id }))).status).toBe(409);
  });

  it("refuses an incomplete request", async () => {
    expect((await add(req({ patientId: "x" }))).status).toBe(400);
    expect((await add(req({ appointmentId: "x" }))).status).toBe(404);
  });
});
