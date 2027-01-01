/** @jest-environment node */
/** People, services and time off against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET as listAppointments, POST as book } from "@/app/api/appointments/route";
import { PATCH as updateDentist } from "@/app/api/dentists/[id]/route";
import { GET as listDentists } from "@/app/api/dentists/route";
import { GET as searchPatients, POST as addPatient } from "@/app/api/patients/route";
import { POST as addService } from "@/app/api/services/route";
import { POST as addTimeOff } from "@/app/api/time-off/route";
import { PATCH as updateUser } from "@/app/api/users/[id]/route";
import { POST as addUser } from "@/app/api/users/route";
import { auth } from "@/auth";
import { createInternalConnector } from "@/connectors/internal";
import { addDays, clinicNow, isNationalHoliday, weekdayOf } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

let MONDAY = addDays(clinicNow(new Date()).date, 7);
while (weekdayOf(MONDAY) !== "MONDAY" || isNationalHoliday(MONDAY)) MONDAY = addDays(MONDAY, 1);

const req = (body?: object, query = "") =>
  new NextRequest(`http://localhost/api${query}`, {
    method: body ? "POST" : "GET",
    ...(body && { body: JSON.stringify(body) }),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const email = () => `${randomUUID()}@test.local`;
const person = (extra = {}) => ({
  name: `Maria ${randomUUID()}`,
  phone: "(11) 98765-4321",
  dateOfBirth: "1990-05-20",
  ...extra,
});
const newDentist = () =>
  prisma.dentist.create({
    data: {
      specialty: "Geral",
      workingHours: [{ day: "MONDAY", start: "08:00", end: "12:00" }],
      user: { create: { name: "Dra. Ana", email: email(), role: "DENTIST" } },
    },
  });
const newPatient = async (extra = {}) => await (await addPatient(req(person(extra)))).json();

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("clinic data", () => {
  beforeEach(() => as("ADMIN"));
  afterEach(() => prisma.timeOff.deleteMany());
  afterAll(() => prisma.$disconnect());

  it("registers a patient who has no email or password", async () => {
    const res = await addPatient(req(person({ email: "", password: "" })));
    expect(res.status).toBe(201);
    const { patient, email: saved } = await res.json();
    expect(saved).toBeNull();
    expect(patient.phone).toBe("5511987654321");
    expect(await prisma.auditLog.count({ where: { entityId: patient.id } })).toBe(1);
  });

  it("keeps the area code 55, which is also the country's", async () => {
    expect((await newPatient({ phone: "(55) 99876-5432" })).patient.phone).toBe("5555998765432");
  });

  it.each([
    ["a weak password", { email: "a@test.local", password: "abc" }],
    ["a password without an email", { password: "Senha1234" }],
    ["a short phone", { phone: "123" }],
    ["an impossible birth date", { dateOfBirth: "1990-02-31" }],
    ["no name", { name: " " }],
  ])("refuses a patient with %s", async (_, extra) => {
    expect((await addPatient(req(person(extra)))).status).toBe(400);
  });

  it("finds patients by name or phone, without their medical notes", async () => {
    const phone = `11${String(Math.random()).slice(2, 11)}`;
    const { name } = await newPatient({ phone, medicalNotes: "Alergia" });
    for (const q of [name.toUpperCase(), phone]) {
      const found = await (
        await searchPatients(req(undefined, `?q=${encodeURIComponent(q)}`))
      ).json();
      expect(found.total).toBe(1);
      expect(JSON.stringify(found)).not.toMatch(/Alergia|medicalNotes/);
    }
  });

  it("creates a dentist who can be given working hours at once", async () => {
    const body = { name: "Dr. Rui", email: email(), password: "Senha1234", role: "DENTIST" };
    const user = await (await addUser(req(body))).json();
    const dentist = await prisma.dentist.findUniqueOrThrow({ where: { userId: user.id } });
    const save = (workingHours: object) => updateDentist(req({ workingHours }), params(dentist.id));
    expect((await save([{ day: "MONDAY", start: "08:00", end: "12:00" }])).status).toBe(200);
    expect((await save([{ day: "MONDAY", start: "12:00", end: "08:00" }])).status).toBe(400);
    expect((await save([{ day: "SEGUNDA", start: "08:00", end: "12:00" }])).status).toBe(400);
  });

  it("does not let an admin lock themselves out, or invent a role", async () => {
    const admin = await prisma.user.create({ data: { name: "Eu", email: email(), role: "ADMIN" } });
    as("ADMIN", admin.id);
    expect((await updateUser(req({ active: false }), params(admin.id))).status).toBe(409);
    expect((await updateUser(req({ role: "PATIENT" }), params(admin.id))).status).toBe(409);
    expect((await updateUser(req({ role: "OWNER" }), params(admin.id))).status).toBe(400);
  });

  describe("an admin who also sees patients", () => {
    const port = () =>
      createInternalConnector({
        clinicName: "Teste",
        slotMinutes: 60,
        booking: "confirmed",
        minNoticeMinutes: 60,
        maxUpcoming: 3,
      });
    const change = (id: string, body: object) => updateUser(req(body), params(id));
    /** As patients see it: in the list, and with free times. */
    async function offered(id: string) {
      const listed = (await port().listProfessionals()).some((p) => p.id === id);
      const find = { professionalId: id, from: MONDAY, to: MONDAY, limit: 50 };
      expect((await port().findSlots(find)).length > 0).toBe(listed);
      as("PATIENT");
      const ids = (await (await listDentists()).json()).map((d: { id: string }) => d.id);
      as("ADMIN");
      expect(ids.includes(id)).toBe(listed);
      return listed;
    }
    async function newOwner() {
      const body = { name: "Dra. Dona", email: email(), password: "Senha1234", role: "ADMIN" };
      const owner = await (await addUser(req({ ...body, seesPatients: true }))).json();
      const dentist = await prisma.dentist.findUniqueOrThrow({ where: { userId: owner.id } });
      const workingHours = [{ day: "MONDAY", start: "08:00", end: "12:00" }];
      await updateDentist(req({ workingHours }), params(dentist.id));
      return { id: owner.id as string, dentistId: dentist.id };
    }

    it("can be booked until they stop, and keeps what was booked", async () => {
      const { id, dentistId } = await newOwner();
      expect(await offered(dentistId)).toBe(true);
      const { patient } = await newPatient();
      const at = (startTime: string, endTime: string) =>
        book(req({ patientId: patient.id, dentistId, date: MONDAY, startTime, endTime }));
      expect((await at("08:00", "09:00")).status).toBe(201);

      // One's own role is closed to change, but not this
      as("ADMIN", id);
      const stopped = await change(id, { seesPatients: false });
      expect(await stopped.json()).toMatchObject({
        role: "ADMIN",
        seesPatients: false,
        upcoming: 1,
      });
      expect(await offered(dentistId)).toBe(false);
      expect((await at("10:00", "11:00")).status).toBe(409);
      expect(await prisma.appointment.count({ where: { dentistId } })).toBe(1);

      await change(id, { seesPatients: true });
      const back = await prisma.dentist.findUniqueOrThrow({ where: { id: dentistId } });
      expect(back.workingHours).toHaveLength(1);
      expect(await offered(dentistId)).toBe(true);
    });

    it("does not see patients unless it was chosen", async () => {
      const body = { name: "Eu", email: email(), password: "Senha1234", role: "ADMIN" };
      const { id } = await (await addUser(req(body))).json();
      expect(await prisma.dentist.count({ where: { userId: id } })).toBe(0);
    });

    it("follows a change of role", async () => {
      const { id, userId } = await newDentist();
      expect((await change(userId, { seesPatients: false })).status).toBe(409);
      expect((await (await change(userId, { role: "ADMIN" })).json()).seesPatients).toBe(true);
      expect(await offered(id)).toBe(true);
      await change(userId, { role: "RECEPTIONIST" });
      expect(await offered(id)).toBe(false);
      expect((await change(userId, { seesPatients: true })).status).toBe(409);
      await change(userId, { role: "DENTIST" });
      expect(await offered(id)).toBe(true);
    });
  });

  it("shows patients the dentists without staff emails", async () => {
    await newDentist();
    as("PATIENT");
    expect(JSON.stringify(await (await listDentists()).json())).not.toContain("@test.local");
  });

  it("never deletes appointments along with a person", async () => {
    const { id, patient } = await newPatient();
    const dentist = await newDentist();
    const body = { patientId: patient.id, dentistId: dentist.id, date: MONDAY };
    const res = await book(req({ ...body, startTime: "08:00", endTime: "09:00" }));
    expect(res.status).toBe(201);
    await expect(prisma.user.delete({ where: { id } })).rejects.toThrow();
    await expect(prisma.patient.delete({ where: { id: patient.id } })).rejects.toThrow();
  });

  it("saves the service, and hides medical notes in appointment lists", async () => {
    const name = `Limpeza ${randomUUID()}`;
    const service = await (await addService(req({ name, durationMinutes: 45 }))).json();
    const { id, patient } = await newPatient({ medicalNotes: "Alergia" });
    const dentist = await newDentist();
    const place = { date: MONDAY, startTime: "08:00", endTime: "08:45" };
    const body = { patientId: patient.id, dentistId: dentist.id, ...place };
    const res = await book(req({ ...body, serviceId: service.id }));
    expect((await res.json()).service.name).toBe(name);
    expect((await book(req({ ...body, serviceId: "x" }))).status).not.toBe(201);
    as("PATIENT", id);
    const list = JSON.stringify(await (await listAppointments(req())).json());
    expect(list).toContain(name);
    expect(list).not.toMatch(/Alergia|medicalNotes/);
  });

  it.each([
    [
      "one dentist, for some hours",
      true,
      { startTime: "08:00", endTime: "10:00" },
      ["10:00", "11:00"],
    ],
    ["the whole clinic, all day", false, {}, []],
  ])("time off for %s blocks staff and WhatsApp", async (_, own, hours, left) => {
    const dentist = await newDentist();
    const { patient } = await newPatient();
    const at = (startTime: string, endTime: string) =>
      book(req({ patientId: patient.id, dentistId: dentist.id, date: MONDAY, startTime, endTime }));
    expect((await at("08:00", "09:00")).status).toBe(201);

    const off = { startDate: MONDAY, endDate: MONDAY, ...hours };
    const res = await addTimeOff(req({ ...off, dentistId: own ? dentist.id : null }));
    expect(res.status).toBe(201);
    if (own) expect((await res.json()).affected).toBe(1);

    const refused = await at("09:00", "10:00");
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain("folga");

    const port = createInternalConnector({
      clinicName: "Teste",
      slotMinutes: 60,
      booking: "confirmed",
      minNoticeMinutes: 60,
      maxUpcoming: 3,
    });
    const find = { professionalId: dentist.id, from: MONDAY, to: MONDAY, limit: 50 };
    expect((await port.findSlots(find)).map((s) => s.start)).toEqual(left);
    await expect(
      port.book({
        patientId: patient.id,
        professionalId: dentist.id,
        date: MONDAY,
        start: "09:00",
        end: "10:00",
        idempotencyKey: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
