/** @jest-environment node */
/** What patients do on the website, and the dashboard's clock. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { DELETE as cancel, PATCH as move } from "@/app/api/portal/appointments/[id]/route";
import { POST as ask } from "@/app/api/portal/appointments/route";
import { GET as slots } from "@/app/api/portal/slots/route";
import { GET as stats } from "@/app/api/stats/route";
import { POST as attend } from "@/app/api/portal/appointments/[id]/attendance/route";
import { auth } from "@/auth";
import {
  addDays,
  clinicToday,
  dateToDb,
  isNationalHoliday,
  mondayOf,
  timeToDb,
} from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

let MONDAY = addDays(mondayOf(clinicToday()), 7);
while (isNationalHoliday(MONDAY)) MONDAY = addDays(MONDAY, 7);

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const req = (method = "GET", body?: object, query = "") =>
  new NextRequest(`http://localhost/api${query}`, {
    method,
    ...(body && { body: JSON.stringify(body) }),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const account = (role: "PATIENT" | "DENTIST") => ({
  create: { email: `${randomUUID()}@test.local`, name: "Teste", role },
});
const newPatient = () =>
  prisma.patient.create({
    data: { phone: "0", dateOfBirth: new Date(0), user: account("PATIENT") },
  });

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("patient portal", () => {
  let dentistId: string;
  let patient: { id: string; userId: string };

  beforeEach(async () => {
    const workingHours = [{ day: "MONDAY", start: "08:00", end: "11:00" }];
    const dentist = await prisma.dentist.create({
      data: { specialty: "Geral", workingHours, user: account("DENTIST") },
    });
    dentistId = dentist.id;
    patient = await newPatient();
    as("PATIENT", patient.userId);
  });
  afterAll(() => prisma.$disconnect());

  const place = (start: string, end: string) => ({ dentistId, date: MONDAY, start, end });
  const request = (start = "09:00", end = "10:00", requestId: string | undefined = randomUUID()) =>
    ask(req("POST", { ...place(start, end), requestId, notes: "Limpeza" }));
  const free = async () => {
    const found = await (
      await slots(req("GET", undefined, `?dentistId=${dentistId}&from=${MONDAY}`))
    ).json();
    return found
      .filter((s: { date: string }) => s.date === MONDAY)
      .map((s: { start: string }) => s.start);
  };

  it("searches everyone in a specialty, however it was typed, and nobody else", async () => {
    const specialty = `Oftalmológia ${randomUUID()}`;
    const person = (name: string) =>
      prisma.dentist.create({
        data: {
          specialty: name,
          workingHours: [{ day: "MONDAY", start: "08:00", end: "09:00" }],
          user: account("DENTIST"),
        },
      });
    const team = [await person(specialty), await person(` ${specialty.toUpperCase()}`)];
    const query = new URLSearchParams({ specialty: specialty.toLowerCase(), from: MONDAY });
    const found = await (await slots(req("GET", undefined, `?${query}`))).json();
    const monday = found.filter((s: { date: string }) => s.date === MONDAY);
    expect(monday.map((s: { professionalId: string }) => s.professionalId).sort()).toEqual(
      team.map((d) => d.id).sort()
    );
    query.set("specialty", "Inexistente");
    expect(await (await slots(req("GET", undefined, `?${query}`))).json()).toEqual([]);
  });

  it("offers only free times, and asks the clinic to approve", async () => {
    expect(await free()).toEqual(["08:00", "09:00", "10:00"]);
    const res = await request();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "pending", start: "09:00" });
    expect(await free()).toEqual(["08:00", "10:00"]);
    const [log] = await prisma.auditLog.findMany({ where: { actorId: patient.userId } });
    expect(log).toMatchObject({ action: "create", details: { via: "portal" } });
  });

  it("makes one appointment when the same request is sent twice", async () => {
    const id = randomUUID();
    const [a, b] = [await request("09:00", "10:00", id), await request("09:00", "10:00", id)];
    expect((await a.json()).id).toBe((await b.json()).id);
  });

  it.each([
    ["taken", "09:00", "10:00"],
    ["outside working hours", "14:00", "15:00"],
    ["of the patient's own making", "08:15", "08:45"],
  ])("refuses a time %s", async (_, start, end) => {
    as("PATIENT", (await newPatient()).userId);
    await request();
    as("PATIENT", patient.userId);
    expect((await request(start, end)).status).toBe(409);
  });

  it("moves a confirmed appointment, which then waits for approval again", async () => {
    const { id } = await (await request()).json();
    await prisma.appointment.update({ where: { id }, data: { status: "SCHEDULED" } });
    const res = await move(req("PATCH", place("10:00", "11:00")), params(id));
    expect(await res.json()).toMatchObject({ id, start: "10:00", status: "pending" });
    expect(await free()).toEqual(["08:00", "09:00"]);
  });

  it("cancels and frees the time", async () => {
    const { id } = await (await request()).json();
    expect((await cancel(req("DELETE"), params(id))).status).toBe(200);
    expect(await free()).toContain("09:00");
  });

  it("records that the patient will come, for an approved appointment of theirs", async () => {
    const { id } = await (await request()).json();
    expect((await attend(req("POST"), params(id))).status).toBe(403); // not approved yet
    await prisma.appointment.update({ where: { id }, data: { status: "SCHEDULED" } });
    as("PATIENT", (await newPatient()).userId);
    expect((await attend(req("POST"), params(id))).status).toBe(403);
    as("PATIENT", patient.userId);
    expect(await (await attend(req("POST"), params(id))).json()).toMatchObject({
      attendanceConfirmed: true,
    });
    const saved = await prisma.appointment.findUniqueOrThrow({ where: { id } });
    expect(saved.attendanceConfirmedAt).not.toBeNull();
  });

  it("never touches another patient's appointment, and is for patients only", async () => {
    const { id } = await (await request()).json();
    as("PATIENT", (await newPatient()).userId);
    expect((await cancel(req("DELETE"), params(id))).status).toBe(403);
    expect((await move(req("PATCH", place("10:00", "11:00")), params(id))).status).toBe(403);
    as("RECEPTIONIST");
    expect((await slots(req())).status).toBe(403);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id } })).status).toBe(
      "REQUESTED"
    );
  });

  it("counts the clinic's day, not the server's, late in the evening", async () => {
    await prisma.appointment.deleteMany();
    const on = (date: string) =>
      prisma.appointment.create({
        data: {
          patientId: patient.id,
          dentistId,
          date: dateToDb(date),
          startTime: timeToDb("09:00"),
          endTime: timeToDb("10:00"),
        },
      });
    await on("2027-01-10"); // Sunday
    await on("2027-01-11"); // Monday
    as("ADMIN");
    // Sunday 22:30 in São Paulo, already Monday in UTC
    jest.useFakeTimers({ now: new Date("2027-01-11T01:30:00Z"), advanceTimers: true });
    const result = await (await stats()).json();
    jest.useRealTimers();
    expect(result.volumeByDay.at(-1)).toEqual({ date: "2027-01-10", count: 1 });
    expect(result.trend.current).toBe(1);
  });
});
