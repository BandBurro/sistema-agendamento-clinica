/** @jest-environment node */
/** Patient records, privacy and the staff view of conversations. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET as readAppointment } from "@/app/api/appointments/[id]/route";
import { GET as listAppointments } from "@/app/api/appointments/route";
import { GET as readChat, PATCH as handChat } from "@/app/api/conversations/[id]/route";
import { GET as listChats } from "@/app/api/conversations/route";
import { GET as exportData } from "@/app/api/patients/[id]/export/route";
import { DELETE as erase, GET as read, PATCH as edit } from "@/app/api/patients/[id]/route";
import { GET as search, POST as add } from "@/app/api/patients/route";
import { GET as myData } from "@/app/api/portal/data/route";
import { auth } from "@/auth";
import { addDays, clinicToday, dateToDb, timeToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { PRIVACY_VERSION } from "@/lib/privacy-notice";
import { NEVER } from "@/modules/assistant";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const req = (method = "GET", body?: object) =>
  new NextRequest("http://localhost/api", { method, ...(body && { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const newPhone = () => `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

async function newPatient({ phone = newPhone(), password = null as string | null } = {}) {
  return prisma.patient.create({
    data: {
      phone,
      dateOfBirth: new Date("1990-05-20"),
      medicalNotes: "Alergia a dipirona",
      cidade: "Campinas",
      user: {
        create: {
          name: "Maria Segredo",
          email: `${randomUUID()}@test.local`,
          password,
          role: "PATIENT",
        },
      },
    },
    include: { user: true },
  });
}
async function newAppointment(patientId: string, date: string, status: "COMPLETED" | "SCHEDULED") {
  const appointment = await prisma.appointment.create({
    data: {
      patient: { connect: { id: patientId } },
      dentist: {
        create: {
          specialty: "Geral",
          workingHours: [],
          user: { create: { name: "Dra. Ana", role: "DENTIST" } },
        },
      },
      date: dateToDb(date),
      startTime: timeToDb("09:00"),
      endTime: timeToDb("10:00"),
      status,
      notes: "Dor no siso da Maria",
      notifications: { create: { phone: "551", message: "Olá, Maria Segredo" } },
    },
    include: { dentist: true },
  });
  return appointment;
}
const newChat = (phone: string, pausedUntil: Date | null = null) =>
  prisma.assistantConversation.create({
    data: {
      phone,
      pausedUntil,
      messages: {
        create: { direction: "INBOUND", text: "Sou a Maria Segredo", handledAt: new Date() },
      },
    },
  });
const YESTERDAY = addDays(clinicToday(), -1);

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("patient records", () => {
  beforeEach(() => as("ADMIN"));
  afterAll(() => prisma.$disconnect());

  it("changes only the fields that were sent", async () => {
    const { id } = await newPatient();
    as("RECEPTIONIST");
    expect((await edit(req("PATCH", { phone: "(11) 91234-5678" }), params(id))).status).toBe(200);
    expect(await (await read(req(), params(id))).json()).toMatchObject({
      phone: "5511912345678",
      name: "Maria Segredo",
      cidade: "Campinas",
      dateOfBirth: "1990-05-20",
    });
    as("ADMIN");
    expect((await (await read(req(), params(id))).json()).medicalNotes).toBe("Alergia a dipirona");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id } });
    expect(log.details).toEqual({ fields: ["phone"] });
  });

  describe("consent to the privacy notice", () => {
    const fields = { name: "Ana Nova", phone: "(11) 91234-5678", dateOfBirth: "1990-05-20" };
    const saved = (id: string) => prisma.patient.findUniqueOrThrow({ where: { id } });
    const register = async (body: object) => {
      const res = await add(req("POST", body));
      expect(res.status).toBe(201);
      return (await res.json()).patient.id as string;
    };

    it("is recorded when staff say so at registration, with who did it", async () => {
      as("RECEPTIONIST", "front-desk");
      const id = await register({ ...fields, privacyAccepted: true });
      const patient = await saved(id);
      expect(patient).toMatchObject({ privacyVersion: PRIVACY_VERSION, privacyVia: "STAFF" });
      expect(patient.privacyAcceptedAt).not.toBeNull();
      const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id } });
      expect(log).toMatchObject({ actorId: "front-desk", details: { privacy: "accepted" } });
    });

    it("stays pending when nobody asked, and can be recorded later, once", async () => {
      as("RECEPTIONIST");
      for (const privacyAccepted of [undefined, false]) {
        const id = await register({ ...fields, privacyAccepted });
        expect(await saved(id)).toMatchObject({
          privacyAcceptedAt: null,
          privacyVersion: null,
          privacyVia: null,
        });
      }
      const { id } = await newPatient();
      expect((await (await read(req(), params(id))).json()).privacy).toBeNull();
      const accept = () => edit(req("PATCH", { privacyAccepted: true }), params(id));
      expect((await accept()).status).toBe(200);
      const first = await saved(id);
      expect(first.privacyVia).toBe("STAFF");
      expect((await (await read(req(), params(id))).json()).privacy).toMatchObject({
        via: "STAFF",
      });

      await accept();
      await edit(req("PATCH", { privacyAccepted: false }), params(id));
      expect((await saved(id)).privacyAcceptedAt).toEqual(first.privacyAcceptedAt);
      expect(
        await prisma.auditLog.count({
          where: { entityId: id, details: { path: ["privacy"], equals: "accepted" } },
        })
      ).toBe(1);
    });

    it("never replaces what the patient accepted themselves", async () => {
      const { id } = await newPatient();
      const own = {
        privacyAcceptedAt: new Date("2026-01-02T12:00:00Z"),
        privacyVersion: "2026-01-01",
        privacyVia: "ONLINE" as const,
      };
      await prisma.patient.update({ where: { id }, data: own });
      as("RECEPTIONIST");
      await edit(req("PATCH", { ...fields, privacyAccepted: true }), params(id));
      expect(await saved(id)).toMatchObject(own);
      as("ADMIN");
      expect(await (await exportData(req(), params(id))).json()).toMatchObject({
        privacyVersion: "2026-01-01",
        privacyVia: "ONLINE",
      });
    });

    it("is not for professionals to record", async () => {
      const patient = await newPatient();
      const { dentist } = await newAppointment(patient.id, YESTERDAY, "COMPLETED");
      as("DENTIST", dentist.userId);
      const res = await edit(req("PATCH", { privacyAccepted: true }), params(patient.id));
      expect(res.status).toBe(403);
    });
  });

  it("does not let staff take over a login through its email", async () => {
    const { id } = await newPatient({ password: "hash" });
    const change = { email: `${randomUUID()}@test.local` };
    expect((await edit(req("PATCH", change), params(id))).status).toBe(409);
    const withoutLogin = await newPatient();
    expect((await edit(req("PATCH", change), params(withoutLogin.id))).status).toBe(200);
  });

  it("refuses bad values", async () => {
    const { id } = await newPatient();
    for (const body of [{ name: " " }, { phone: "1" }, { dateOfBirth: "1990-02-31" }]) {
      expect((await edit(req("PATCH", body), params(id))).status).toBe(400);
    }
  });

  it("shows a dentist only their own patients, and never lets them edit", async () => {
    const { id } = await newPatient();
    const { dentist } = await newAppointment(id, YESTERDAY, "COMPLETED");
    as("DENTIST", dentist.userId);
    expect((await read(req(), params(id))).status).toBe(200);
    expect((await read(req(), params((await newPatient()).id))).status).toBe(404);
    expect((await edit(req("PATCH", { name: "X" }), params(id))).status).toBe(403);
    expect((await erase(req("DELETE"), params(id))).status).toBe(403);
  });

  it("keeps medical notes between those who treat the patient and admins", async () => {
    const { id } = await newPatient();
    const { dentist } = await newAppointment(id, YESTERDAY, "COMPLETED");
    const change = { medicalNotes: "Alergia a látex" };

    as("DENTIST", dentist.userId);
    expect((await edit(req("PATCH", change), params(id))).status).toBe(200);
    expect((await (await read(req(), params(id))).json()).medicalNotes).toBe("Alergia a látex");
    expect((await edit(req("PATCH", { ...change, phone: "11912345678" }), params(id))).status).toBe(
      403
    );
    expect((await edit(req("PATCH", change), params((await newPatient()).id))).status).toBe(404);

    as("RECEPTIONIST");
    expect(await (await read(req(), params(id))).json()).not.toHaveProperty("medicalNotes");
    expect((await edit(req("PATCH", { medicalNotes: "" }), params(id))).status).toBe(403);
    const person = { name: "Novo", phone: "11912345678", dateOfBirth: "1990-01-01" };
    expect((await add(req("POST", { ...person, ...change }))).status).toBe(403);
    expect((await add(req("POST", person))).status).toBe(201);
  });

  it("lists to a dentist only their own patients and visits", async () => {
    const mine = await newPatient();
    const other = await newPatient();
    const { dentist } = await newAppointment(mine.id, addDays(YESTERDAY, -5), "COMPLETED");
    await newAppointment(mine.id, YESTERDAY, "COMPLETED");
    await newAppointment(other.id, YESTERDAY, "COMPLETED");
    as("DENTIST", dentist.userId);
    const list = async (query: string) =>
      (await search(new NextRequest(`http://localhost/api/patients${query}`))).json();
    for (const query of ["", "?q=segredo"]) {
      const { patients, total } = await list(query);
      expect(total).toBe(1);
      expect(patients[0].id).toBe(mine.id);
      expect(patients[0].appointments[0].date).toContain(addDays(YESTERDAY, -5));
    }
    expect(await list("?view=names")).toHaveLength(1);
  });

  it("does not show patients what staff wrote about their appointments", async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient.id, YESTERDAY, "COMPLETED");
    as("PATIENT", patient.userId);
    const seen = [
      await listAppointments(req()),
      await readAppointment(req(), params(id)),
      await myData(),
    ];
    for (const res of seen) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(await res.json())).not.toContain("siso");
    }
    as("ADMIN");
    const full = await (await exportData(req(), params(patient.id))).json();
    expect(full.appointments[0].notes).toContain("siso");
  });

  it("gives a patient all of their data and nobody else's", async () => {
    const patient = await newPatient();
    await newAppointment(patient.id, YESTERDAY, "COMPLETED");
    await newChat(patient.phone);
    as("PATIENT", patient.userId);
    const text = JSON.stringify(await (await myData()).json());
    for (const part of ["Maria Segredo", "dipirona", "Campinas", "Dra. Ana", "Sou a Maria"]) {
      expect(text).toContain(part);
    }
    expect((await exportData(req(), params(patient.id))).status).toBe(403);
  });

  it("leaves a shared number's conversation out of the export and the removal", async () => {
    const phone = newPhone();
    const [mother] = [await newPatient({ phone }), await newPatient({ phone })];
    const chat = await newChat(phone);
    const data = await (await exportData(req(), params(mother.id))).json();
    expect(data.whatsappMessages).toEqual([]);
    expect((await erase(req("DELETE"), params(mother.id))).status).toBe(200);
    expect(await prisma.assistantConversation.count({ where: { id: chat.id } })).toBe(1);
  });

  it("removes everything personal but keeps the appointment", async () => {
    const patient = await newPatient({ password: "hash" });
    const appointment = await newAppointment(patient.id, YESTERDAY, "COMPLETED");
    const chat = await newChat(patient.phone);
    expect((await erase(req("DELETE"), params(patient.id))).status).toBe(200);

    const left = await prisma.appointment.findUniqueOrThrow({
      where: { id: appointment.id },
      include: {
        notifications: true,
        patient: { include: { user: { omit: { password: false } } } },
      },
    });
    const text = JSON.stringify(left);
    for (const part of ["Maria", "dipirona", "Campinas", "siso", patient.phone, "1990", "hash"]) {
      expect(text).not.toContain(part);
    }
    expect(left.patient.user).toMatchObject({ email: null, active: false });
    expect(left.notifications[0].status).toBe("SKIPPED");
    expect(await prisma.assistantConversation.count({ where: { id: chat.id } })).toBe(0);
    expect((await read(req(), params(patient.id))).status).toBe(404);
  });

  it("does not remove a patient who still has an appointment coming", async () => {
    const { id } = await newPatient();
    await newAppointment(id, addDays(clinicToday(), 1), "SCHEDULED");
    expect((await erase(req("DELETE"), params(id))).status).toBe(409);
    expect((await read(req(), params(id))).status).toBe(200);
  });

  describe("conversations", () => {
    const hand = (id: string, handledBy: string) =>
      handChat(req("PATCH", { handledBy }), params(id));

    it("shows who is waiting for staff first, by the patient's name", async () => {
      const { phone } = await newPatient();
      const waiting = await newChat(phone, new Date(Date.now() + 60_000));
      await newChat(newPhone());
      const { conversations } = await (await listChats(req())).json();
      expect(conversations[0]).toMatchObject({
        id: waiting.id,
        patients: ["Maria Segredo"],
        handledBy: "staff",
        preview: "Sou a Maria Segredo",
      });
      await prisma.assistantConversation.deleteMany();
    });

    it("moves between staff and the assistant", async () => {
      const { id } = await newChat(newPhone());
      expect((await (await hand(id, "staff")).json()).handledBy).toBe("staff");
      expect((await (await hand(id, "assistant")).json()).handledBy).toBe("assistant");
      expect((await hand(id, "nobody")).status).toBe(400);
    });

    it("cannot bring back the assistant for someone who sent PARAR", async () => {
      const { id } = await newChat(newPhone(), NEVER);
      expect((await hand(id, "assistant")).status).toBe(409);
      expect((await (await readChat(req(), params(id))).json()).handledBy).toBe("stopped");
    });

    it.each(["DENTIST", "PATIENT"])("is closed to a %s", async (role) => {
      const { id } = await newChat(newPhone());
      as(role);
      expect((await listChats(req())).status).toBe(403);
      expect((await readChat(req(), params(id))).status).toBe(403);
      expect((await hand(id, "assistant")).status).toBe(403);
    });
  });
});
