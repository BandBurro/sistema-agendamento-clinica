/** @jest-environment node */
import { NextRequest } from "next/server";
import { GET, PATCH, DELETE } from "@/app/api/appointments/[id]/route";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { queueAppointmentNews } from "@/services/notification";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/prisma", () => {
  const appointment = { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() };
  const tx = {
    appointment: { ...appointment, findUniqueOrThrow: appointment.findUnique },
    auditLog: { create: jest.fn() },
  };
  return {
    prisma: { appointment, $transaction: (work: (t: typeof tx) => unknown) => work(tx) },
  };
});
// Access only: bookingSafety.test.ts covers these checks
jest.mock("@/modules/appointments/booking", () => ({
  ...jest.requireActual("@/modules/appointments/booking"),
  lockCalendar: jest.fn(),
  assertValidTime: jest.fn(),
  assertNoClash: jest.fn(),
}));
jest.mock("@/services/notification", () => ({
  queueAppointmentNews: jest.fn(),
  deliverNotifications: jest.fn(),
}));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

const mockAuth = auth as unknown as jest.Mock;
const db = prisma.appointment as unknown as Record<"findUnique" | "update" | "delete", jest.Mock>;

const appointment = {
  id: "appt-1",
  status: "SCHEDULED",
  date: new Date("2027-01-04T00:00:00Z"),
  startTime: new Date("1970-01-01T09:00:00Z"),
  endTime: new Date("1970-01-01T10:00:00Z"),
  patient: {
    id: "patient-1",
    medicalNotes: "Alergia a penicilina",
    user: { id: "user-patient", name: "João", email: "joao@example.com" },
  },
  dentist: {
    id: "dentist-1",
    user: { id: "user-dentist", name: "Dra. Ana", email: "ana@example.com" },
  },
};

const ADMIN = { id: "user-admin", role: "ADMIN" };
const RECEPTIONIST = { id: "user-reception", role: "RECEPTIONIST" };
const DENTIST = { id: "user-dentist", role: "DENTIST" };
const OTHER_DENTIST = { id: "user-other-dentist", role: "DENTIST" };
const PATIENT = { id: "user-patient", role: "PATIENT" };
const OTHER_PATIENT = { id: "user-other-patient", role: "PATIENT" };
const UNKNOWN_ROLE = { id: "user-patient", role: undefined };

type Caller = { id: string; role?: string } | null;
type Handler = (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>;

function call(handler: Handler, method: string, user: Caller, body?: object) {
  mockAuth.mockResolvedValue(user ? { user } : null);
  const req = new NextRequest("http://localhost/api/appointments/appt-1", {
    method,
    ...(body && { body: JSON.stringify(body) }),
  });
  return handler(req, { params: Promise.resolve({ id: "appt-1" }) });
}

const get = (user: Caller) => call(GET, "GET", user);
const patch = (user: Caller, body: object) => call(PATCH, "PATCH", user, body);
const remove = (user: Caller) => call(DELETE, "DELETE", user);

beforeEach(() => {
  jest.clearAllMocks();
  db.findUnique.mockResolvedValue(appointment);
  db.update.mockImplementation(async ({ data }) => ({ ...appointment, ...data }));
  db.delete.mockResolvedValue(appointment);
});

describe("GET /api/appointments/[id]", () => {
  it.each([
    ["another patient", OTHER_PATIENT],
    ["another dentist", OTHER_DENTIST],
    ["a session without a role", UNKNOWN_ROLE],
  ])("returns 403 and no appointment data to %s", async (_name, user) => {
    const res = await get(user);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  it.each([
    ["the patient", PATIENT],
    ["the dentist", DENTIST],
    ["a receptionist", RECEPTIONIST],
    ["an admin", ADMIN],
  ])("returns the appointment to %s", async (_name, user) => {
    const res = await get(user);
    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe("appt-1");
  });

  it("returns 401 without a session", async () => {
    expect((await get(null)).status).toBe(401);
    expect(db.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the appointment does not exist", async () => {
    db.findUnique.mockResolvedValue(null);
    expect((await get(PATIENT)).status).toBe(404);
  });
});

describe("PATCH /api/appointments/[id]", () => {
  const reschedule = { date: "2027-01-12", startTime: "10:00", endTime: "10:30" };

  it.each([
    ["another patient changing the status", OTHER_PATIENT, { status: "CANCELLED" }],
    ["another patient rescheduling", OTHER_PATIENT, reschedule],
    ["another patient editing the notes", OTHER_PATIENT, { notes: "x" }],
    ["the patient changing the status", PATIENT, { status: "CANCELLED" }],
    ["the patient rescheduling", PATIENT, reschedule],
    ["another dentist changing the status", OTHER_DENTIST, { status: "IN_PROGRESS" }],
    ["another dentist editing the notes", OTHER_DENTIST, { notes: "x" }],
    ["the dentist rescheduling", DENTIST, reschedule],
    ["the dentist moving only the start time", DENTIST, { startTime: "10:00" }],
    ["the dentist cancelling", DENTIST, { status: "CANCELLED" }],
  ])("returns 403 and changes nothing for %s", async (_name, user, body) => {
    const res = await patch(user, body);
    expect(res.status).toBe(403);
    expect(db.update).not.toHaveBeenCalled();
    expect(queueAppointmentNews).not.toHaveBeenCalled();
    expect(queueAppointmentNews).not.toHaveBeenCalled();
  });

  it("does not let a patient approve their own request", async () => {
    db.findUnique.mockResolvedValue({ ...appointment, status: "REQUESTED" });
    expect((await patch(PATIENT, { status: "SCHEDULED" })).status).toBe(403);
    expect(db.update).not.toHaveBeenCalled();
  });

  it.each([
    ["the dentist changing the status", DENTIST, { status: "IN_PROGRESS" }],
    ["the dentist editing the notes", DENTIST, { notes: "x" }],
    ["a receptionist rescheduling", RECEPTIONIST, reschedule],
    ["a receptionist cancelling", RECEPTIONIST, { status: "CANCELLED" }],
    ["an admin rescheduling", ADMIN, reschedule],
  ])("allows %s", async (_name, user, body) => {
    expect((await patch(user, body)).status).toBe(200);
    expect(db.update).toHaveBeenCalledTimes(1);
  });

  it("returns 401 without a session", async () => {
    expect((await patch(null, { notes: "x" })).status).toBe(401);
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/appointments/[id]", () => {
  it.each([
    ["the patient", PATIENT],
    ["another patient", OTHER_PATIENT],
    ["the dentist", DENTIST],
  ])("returns 403 to %s", async (_name, user) => {
    expect((await remove(user)).status).toBe(403);
    expect(db.delete).not.toHaveBeenCalled();
  });

  it("allows a receptionist", async () => {
    expect((await remove(RECEPTIONIST)).status).toBe(200);
    expect(db.delete).toHaveBeenCalledTimes(1);
  });
});
