/** @jest-environment node */
/** Check-in, waiting list and calls against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/appointments/[id]/route";
import { POST } from "@/app/api/appointments/[id]/visit/route";
import { GET as calls } from "@/app/api/front-desk/calls/route";
import { auth } from "@/auth";
import type { AppointmentStatus } from "@/generated/prisma/client";
import { addDays, clinicToday, dateToDb, timeToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { calledName } from "@/modules/appointments/visit";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const visit = (id: string, action: string) =>
  POST(
    new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify({ action }) }),
    { params: Promise.resolve({ id }) }
  );

describe("calledName", () => {
  it.each([
    ["Camila Ferreira", "Camila F."],
    ["João de Souza lima", "João L."],
    ["Pelé", "Pelé"],
  ])("calls %s as %s", (name, called) => expect(calledName(name)).toBe(called));
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("front desk", () => {
  const today = clinicToday();

  async function appointment({
    date = today,
    status = "SCHEDULED" as AppointmentStatus,
    room = null as string | null,
  } = {}) {
    const user = (role: "DENTIST" | "PATIENT", name: string) => ({
      create: { name, email: `${randomUUID()}@test.local`, role },
    });
    const dentist = await prisma.dentist.create({
      data: { specialty: "Geral", room, workingHours: [], user: user("DENTIST", "Dra. Ana") },
    });
    const patient = await prisma.patient.create({
      data: {
        phone: "11999990000",
        dateOfBirth: dateToDb("1990-01-01"),
        user: user("PATIENT", "Camila Ferreira"),
      },
    });
    const created = await prisma.appointment.create({
      data: {
        dentistId: dentist.id,
        patientId: patient.id,
        date: dateToDb(date),
        startTime: timeToDb("09:00"),
        endTime: timeToDb("10:00"),
        status,
      },
    });
    return { id: created.id, dentistUser: dentist.userId, patientUser: patient.userId };
  }

  beforeEach(() => as("RECEPTIONIST"));
  afterEach(() => prisma.appointment.deleteMany({ where: { date: dateToDb(today) } }));
  afterAll(() => prisma.$disconnect());

  it("checks in once, calls, and shows the call without the full name", async () => {
    const { id } = await appointment({ room: "Sala 2" });
    const first = await (await visit(id, "arrive")).json();
    expect(first.arrivedAt).toEqual(expect.any(String));
    expect((await (await visit(id, "arrive")).json()).arrivedAt).toBe(first.arrivedAt);
    expect(await (await calls()).json()).toEqual([]);

    expect((await visit(id, "call")).status).toBe(200);
    const shown = await (await calls()).json();
    expect(shown).toEqual([
      expect.objectContaining({ id, name: "Camila F.", room: "Sala 2", professional: "Dra. Ana" }),
    ]);
    expect(JSON.stringify(shown)).not.toMatch(/Ferreira|11999990000/);
    expect(await prisma.auditLog.count({ where: { entityId: id } })).toBe(3);

    expect((await visit(id, "undo")).status).toBe(200);
    expect(await (await calls()).json()).toEqual([]);
  });

  it("puts the newest call first when someone is called again", async () => {
    const [a, b] = [await appointment(), await appointment()];
    for (const { id } of [a, b]) await visit(id, "arrive");
    for (const { id } of [a, b, a]) await visit(id, "call");
    const shown = await (await calls()).json();
    expect(shown.map((c: { id: string }) => c.id)).toEqual([a.id, b.id]);
  });

  it.each([
    ["on another day", { date: addDays(today, 1) }, "arrive"],
    ["who was not confirmed", { status: "REQUESTED" as const }, "arrive"],
    ["whose appointment was cancelled", { status: "CANCELLED" as const }, "arrive"],
    ["who has not arrived", {}, "call"],
  ])("refuses a patient %s", async (_, extra, action) => {
    const { id } = await appointment(extra);
    expect((await visit(id, action)).status).toBe(409);
  });

  it("lets professionals call only their own patients, and check nobody in", async () => {
    const { id, dentistUser, patientUser } = await appointment();
    await visit(id, "arrive");
    as("DENTIST", dentistUser);
    expect((await visit(id, "call")).status).toBe(200);
    expect((await visit(id, "undo")).status).toBe(403);
    as("DENTIST", "someone-else");
    expect((await visit(id, "call")).status).toBe(403);
    as("PATIENT", patientUser);
    expect((await visit(id, "arrive")).status).toBe(403);
    expect((await calls()).status).toBe(403);
  });

  it("refuses an unknown action or appointment", async () => {
    const { id } = await appointment();
    expect((await visit(id, "leave")).status).toBe(400);
    expect((await visit("nope", "arrive")).status).toBe(404);
  });

  it("forgets the visit when the appointment goes back to a request", async () => {
    const { id } = await appointment();
    await visit(id, "arrive");
    const res = await PATCH(
      new NextRequest("http://localhost/api", {
        method: "PATCH",
        body: JSON.stringify({ status: "REQUESTED" }),
      }),
      { params: Promise.resolve({ id }) }
    );
    expect((await res.json()).arrivedAt).toBeNull();
  });
});
