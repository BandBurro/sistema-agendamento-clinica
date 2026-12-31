/** @jest-environment node */
/** The appointment routes against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/appointments/[id]/route";
import { POST } from "@/app/api/appointments/route";
import { auth } from "@/auth";
import { createInternalConnector } from "@/connectors/internal";
import {
  addDays,
  clinicNow,
  dateToDb,
  isNationalHoliday,
  timeFromDb,
  timeToDb,
  weekdayOf,
} from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { sendAppointmentConfirmation } from "@/services/notification";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("@/services/notification", () => ({
  sendAppointmentConfirmation: jest.fn().mockResolvedValue(undefined),
  sendStatusUpdate: jest.fn().mockResolvedValue(undefined),
}));

const today = clinicNow(new Date()).date;
let MONDAY = addDays(today, 7);
while (weekdayOf(MONDAY) !== "MONDAY" || isNationalHoliday(MONDAY)) MONDAY = addDays(MONDAY, 1);
const HOURS = [
  { day: "MONDAY", start: "08:00", end: "12:00" },
  { day: "MONDAY", start: "13:00", end: "18:00" },
];

const account = (role: "PATIENT" | "DENTIST") => ({
  email: `${randomUUID()}@test.local`,
  name: "Teste",
  password: "x",
  role,
});
const newPatient = () =>
  prisma.patient.create({
    data: { phone: "0", dateOfBirth: new Date("1990-01-01"), user: { create: account("PATIENT") } },
  });
const newDentist = (workingHours: object = HOURS) =>
  prisma.dentist.create({
    data: { specialty: "Geral", workingHours, user: { create: account("DENTIST") } },
  });

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });

const request = (method: string, body: object) =>
  new NextRequest("http://localhost/api/appointments", { method, body: JSON.stringify(body) });
const post = (body: object) => POST(request("POST", body));
const patch = (id: string, body: object) =>
  PATCH(request("PATCH", body), { params: Promise.resolve({ id }) });

let patientId: string;
let patientUserId: string;
let dentistId: string;

const at = (startTime: string, endTime: string, extra = {}) => ({
  patientId,
  dentistId,
  date: MONDAY,
  startTime,
  endTime,
  ...extra,
});

/** Straight into the database, as rows from before these checks existed. */
const existing = async (start: string, end: string, extra: object = {}) =>
  prisma.appointment.create({
    data: {
      patientId: (await newPatient()).id,
      dentistId,
      date: dateToDb(MONDAY),
      startTime: timeToDb(start),
      endTime: timeToDb(end),
      status: "SCHEDULED",
      ...extra,
    },
  });
const timeOf = async (id: string) =>
  timeFromDb((await prisma.appointment.findUniqueOrThrow({ where: { id } })).startTime);

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("booking safety", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    as("RECEPTIONIST");
    const patient = await newPatient();
    patientId = patient.id;
    patientUserId = patient.userId;
    dentistId = (await newDentist()).id;
  });
  afterAll(() => prisma.$disconnect());

  describe("creating", () => {
    it("books a free time, including one that only touches another", async () => {
      await existing("09:00", "10:00");
      expect((await post(at("10:00", "11:00"))).status).toBe(201);
    });

    it.each([
      ["the same time", "09:00", "10:00"],
      ["an overlapping start", "08:30", "09:30"],
      ["a time inside it", "09:15", "09:45"],
      ["a time around it", "08:00", "11:00"],
    ])("refuses %s as another appointment of the dentist", async (_, start, end) => {
      await existing("09:00", "10:00", { status: "REQUESTED" });
      const res = await post(at(start, end));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("O dentista já tem consulta das 09:00 às 10:00.");
    });

    it("refuses a second appointment for the patient at the same time", async () => {
      await existing("09:00", "10:00", { patientId, dentistId: (await newDentist()).id });
      const res = await post(at("09:30", "10:30"));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("O paciente já tem consulta");
    });

    it("ignores cancelled appointments", async () => {
      await existing("09:00", "10:00", { status: "CANCELLED" });
      expect((await post(at("09:00", "10:00"))).status).toBe(201);
    });

    it.each([
      ["ending before it starts", ["10:00", "09:00"], {}, 400],
      ["with no duration", ["10:00", "10:00"], {}, 400],
      ["with a malformed time", ["9h", "10:00"], {}, 400],
      ["on a date that does not exist", ["09:00", "10:00"], { date: "2027-02-30" }, 400],
      ["in the past", ["09:00", "10:00"], { date: addDays(MONDAY, -28) }, 400],
      ["before opening", ["07:30", "08:30"], {}, 409],
      ["past closing", ["17:30", "18:30"], {}, 409],
      ["across the lunch break", ["11:30", "13:30"], {}, 409],
      ["on a day off", ["09:00", "10:00"], { date: addDays(MONDAY, 1) }, 409],
      ["with an unknown dentist", ["09:00", "10:00"], { dentistId: "nope" }, 404],
    ])("refuses an appointment %s", async (_, [start, end], extra, status) => {
      const res = await post(at(start, end, extra));
      expect(res.status).toBe(status);
      expect((await res.json()).error).toEqual(expect.any(String));
      expect(await prisma.appointment.count({ where: { patientId } })).toBe(0);
    });

    it("applies the same checks to patients in the portal", async () => {
      await existing("09:00", "10:00");
      as("PATIENT", patientUserId);
      expect((await post(at("09:00", "10:00"))).status).toBe(409);
      expect((await post(at("10:00", "11:00"))).status).toBe(201);
    });

    it("lets one of several simultaneous bookings win", async () => {
      const patients = await Promise.all([1, 2, 3, 4, 5].map(newPatient));
      const results = await Promise.all(
        patients.map((p) => post(at("09:00", "10:00", { patientId: p.id })))
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    });

    it("lets reception or the WhatsApp assistant win a slot, never both", async () => {
      const assistant = createInternalConnector({
        clinicName: "Clínica",
        slotMinutes: 60,
        booking: "confirmed",
        minNoticeMinutes: 60,
        maxUpcoming: 3,
      });
      const other = await newPatient();
      await Promise.allSettled([
        post(at("09:00", "10:00")),
        assistant.book({
          patientId: other.id,
          professionalId: dentistId,
          date: MONDAY,
          start: "09:00",
          end: "10:00",
          idempotencyKey: randomUUID(),
        }),
      ]);
      expect(await prisma.appointment.count({ where: { dentistId } })).toBe(1);
    });
  });

  describe("changing", () => {
    it("refuses moving onto another appointment, and leaves it where it was", async () => {
      await existing("09:00", "10:00");
      const mine = await existing("14:00", "15:00");
      const res = await patch(mine.id, { startTime: "09:30", endTime: "10:30" });
      expect(res.status).toBe(409);
      expect(await timeOf(mine.id)).toBe("14:00");
    });

    it("moves to a free time, even one overlapping its own old time", async () => {
      const mine = await existing("14:00", "15:00");
      expect((await patch(mine.id, { startTime: "14:30", endTime: "15:30" })).status).toBe(200);
      expect(await timeOf(mine.id)).toBe("14:30");
    });

    it.each([
      ["out of hours", { startTime: "18:00", endTime: "19:00" }, 409],
      ["to a day off", { date: addDays(MONDAY, 1) }, 409],
      ["to the past", { date: addDays(MONDAY, -28) }, 400],
      ["to end before it starts", { endTime: "08:00" }, 400],
    ])("refuses moving %s", async (_, body, status) => {
      const mine = await existing("14:00", "15:00");
      expect((await patch(mine.id, body)).status).toBe(status);
    });

    it("lets only one of two appointments move to the same time", async () => {
      const [a, b] = [await existing("09:00", "10:00"), await existing("10:00", "11:00")];
      const to = { startTime: "14:00", endTime: "15:00" };
      const results = await Promise.all([patch(a.id, to), patch(b.id, to)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it("still lets staff work on old appointments that already clash", async () => {
      await existing("09:00", "10:00");
      const old = await existing("09:00", "10:00");
      const same = { date: MONDAY, startTime: "09:00", endTime: "10:00", notes: "ok" };
      expect((await patch(old.id, same)).status).toBe(200);
      expect((await patch(old.id, { status: "IN_PROGRESS" })).status).toBe(200);
      expect((await patch(old.id, { status: "CANCELLED" })).status).toBe(200);
    });

    it("refuses bringing back a cancelled appointment whose time was taken", async () => {
      const cancelled = await existing("09:00", "10:00", { status: "CANCELLED" });
      await existing("09:00", "10:00");
      expect((await patch(cancelled.id, { status: "REQUESTED" })).status).toBe(409);
    });

    it("does not approve a request cancelled a moment earlier", async () => {
      const request = await existing("09:00", "10:00", { status: "REQUESTED" });
      const results = await Promise.all([
        patch(request.id, { status: "CANCELLED" }),
        patch(request.id, { status: "SCHEDULED" }),
      ]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it("approves one of two old requests for the same time, not both", async () => {
      const [a, b] = [
        await existing("09:00", "10:00", { status: "REQUESTED" }),
        await existing("09:00", "10:00", { status: "REQUESTED" }),
      ];
      expect((await patch(a.id, { status: "SCHEDULED" })).status).toBe(200);
      expect((await patch(b.id, { status: "SCHEDULED" })).status).toBe(409);
      expect(sendAppointmentConfirmation).toHaveBeenCalledTimes(1);
    });
  });
});
