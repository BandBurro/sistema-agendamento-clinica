/** @jest-environment node */
/** No-shows and reports against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/appointments/[id]/route";
import { POST as visit } from "@/app/api/appointments/[id]/visit/route";
import { POST as book } from "@/app/api/appointments/route";
import { GET as report } from "@/app/api/reports/route";
import { auth } from "@/auth";
import type { AppointmentStatus } from "@/generated/prisma/client";
import { addDays, clinicToday, dateToDb, timeToDb, weekdayOf } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { summarize, toCsv } from "@/modules/reports";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

const as = (role: string) =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id: "staff", role } });
const send = (method: string, body: object) =>
  new NextRequest("http://localhost/api", { method, body: JSON.stringify(body) });
const change = (id: string, body: object) =>
  PATCH(send("PATCH", body), { params: Promise.resolve({ id }) });
const get = (query: string) => report(new NextRequest(`http://localhost/api/reports?${query}`));

describe("summarize", () => {
  it("counts the rate only among visits that had an outcome", () => {
    const row = (status: AppointmentStatus, count: number, past = true) => ({
      status,
      count,
      past,
    });
    expect(
      summarize([
        row("COMPLETED", 3),
        row("NO_SHOW", 1),
        row("CANCELLED", 5),
        row("SCHEDULED", 2),
        row("SCHEDULED", 7, false),
      ])
    ).toEqual({ total: 18, completed: 3, noShow: 1, cancelled: 5, open: 2, noShowRate: 25 });
    expect(summarize([]).noShowRate).toBeNull();
  });
});

describe("toCsv", () => {
  it("keeps names as text", () => {
    const none = { total: 1, completed: 0, noShow: 0, cancelled: 0, open: 0, noShowRate: null };
    const csv = toCsv({
      from: "",
      to: "",
      all: none,
      absentees: [],
      professionals: [{ id: "1", name: '=HYPERLINK("x")', specialty: "A;B", ...none }],
    });
    expect(csv).toContain(`"'=HYPERLINK(""x"")";"A;B";"1"`);
  });
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("no-shows", () => {
  const today = clinicToday();
  const yesterday = addDays(today, -1);
  // Far from the other tests' dates, so that the counts are ours alone
  const LONG_AGO = "2020-03-02";
  let dentistId: string;
  let patientId: string;

  beforeAll(async () => {
    const user = (role: "DENTIST" | "PATIENT", name: string) => ({
      create: { name, email: `${randomUUID()}@test.local`, role },
    });
    const day = { start: "00:00", end: "23:59" };
    dentistId = (
      await prisma.dentist.create({
        data: {
          specialty: "Geral",
          workingHours: [0, 1].map((n) => ({ day: weekdayOf(addDays(today, n)), ...day })),
          user: user("DENTIST", "Dra. Ana"),
        },
      })
    ).id;
    patientId = (
      await prisma.patient.create({
        data: {
          phone: "11999990000",
          dateOfBirth: dateToDb("1990-01-01"),
          user: user("PATIENT", "Camila Ferreira"),
        },
      })
    ).id;
  });
  beforeEach(() => as("ADMIN"));
  afterEach(() => prisma.appointment.deleteMany({ where: { dentistId } }));
  afterAll(() => prisma.$disconnect());

  const make = (status: AppointmentStatus, date = yesterday, start = "09:00") =>
    prisma.appointment.create({
      data: {
        dentistId,
        patientId,
        date: dateToDb(date),
        startTime: timeToDb(start),
        endTime: timeToDb(start.replace(/00$/, "30")),
        status,
      },
    });

  it("records one without telling the patient, and undoes it", async () => {
    const { id } = await make("SCHEDULED");
    expect((await change(id, { status: "NO_SHOW" })).status).toBe(200);
    expect((await change(id, { status: "SCHEDULED" })).status).toBe(200);
    expect(await prisma.notification.count({ where: { appointmentId: id } })).toBe(0);
  });

  it("refuses one before the appointment starts, or after the patient arrived", async () => {
    const later = await make("SCHEDULED", addDays(today, 1));
    expect((await change(later.id, { status: "NO_SHOW" })).status).toBe(409);
    const here = await make("SCHEDULED", today, "00:00");
    const arrive = send("POST", { action: "arrive" });
    await visit(arrive, { params: Promise.resolve({ id: here.id }) });
    expect((await change(here.id, { status: "NO_SHOW" })).status).toBe(409);
  });

  it("frees the time, and cannot take it back once someone else has it", async () => {
    const missed = await make("NO_SHOW", today, "00:00");
    const body = { patientId, dentistId, date: today, startTime: "00:00", endTime: "00:30" };
    expect((await book(send("POST", body))).status).toBe(201);
    expect((await change(missed.id, { status: "SCHEDULED" })).status).toBe(409);
  });

  it("does not move a missed appointment to another day", async () => {
    const { id } = await make("NO_SHOW");
    expect((await change(id, { date: addDays(today, 1) })).status).toBe(409);
  });

  it("reports a period by professional, with who missed more than once", async () => {
    for (const [status, hour] of [
      ["COMPLETED", "08:00"],
      ["COMPLETED", "09:00"],
      ["NO_SHOW", "10:00"],
      ["NO_SHOW", "11:00"],
      ["SCHEDULED", "12:00"],
    ] as const) {
      await make(status, LONG_AGO, hour);
    }
    await make("COMPLETED", addDays(LONG_AGO, 1));
    const body = await (await get(`from=${LONG_AGO}&to=${LONG_AGO}`)).json();
    const numbers = { total: 5, completed: 2, noShow: 2, cancelled: 0, open: 1, noShowRate: 50 };
    expect(body.all).toEqual(numbers);
    expect(body.professionals).toEqual([
      { id: dentistId, name: "Dra. Ana", specialty: "Geral", ...numbers },
    ]);
    expect(body.absentees).toEqual([{ id: patientId, name: "Camila Ferreira", noShow: 2 }]);

    const csv = await get(`from=${LONG_AGO}&to=${LONG_AGO}&format=csv`);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain('"Dra. Ana";"Geral";"5";"2";"2";"0";"1";"50"');
  });

  it.each(["from=2026-02-30", "from=2026-05-02&to=2026-05-01", "from=2020-01-01&to=2026-01-01"])(
    "refuses the period %s",
    async (query) => expect((await get(query)).status).toBe(400)
  );

  it("is for admins only", async () => {
    as("RECEPTIONIST");
    expect((await get("")).status).toBe(403);
  });
});
