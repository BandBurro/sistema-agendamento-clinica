/** @jest-environment node */
/** Change history and own days off against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET as history } from "@/app/api/history/route";
import { DELETE as removeTimeOff } from "@/app/api/time-off/[id]/route";
import { GET as listTimeOff, POST as addTimeOff } from "@/app/api/time-off/route";
import { auth } from "@/auth";
import { audit } from "@/lib/audit";
import { addDays, clinicToday, dateToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { describeDetails, type History } from "@/modules/history";

jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

const as = (role: string, id = "staff") =>
  (auth as unknown as jest.Mock).mockResolvedValue({ user: { id, role } });
const get = async (query = ""): Promise<History> =>
  (await history(new NextRequest(`http://localhost/api/history?${query}`))).json();

describe("describeDetails", () => {
  it.each([
    ["appointment", { status: ["SCHEDULED", "NO_SHOW"] }, "Agendado → Não compareceu"],
    [
      "appointment",
      { via: "portal", from: "2026-05-04 09:00", to: "2026-05-05 10:00" },
      "de 04/05/2026 09:00 para 05/05/2026 10:00 · pelo portal",
    ],
    ["patient", { fields: ["phone", "medicalNotes"] }, "telefone, observações de saúde"],
    ["user", { role: ["RECEPTIONIST", "ADMIN"] }, "perfil: recepção → administração"],
    ["user", { active: false }, "desativou o acesso"],
    ["user", { seesPatients: true }, "passou a atender pacientes"],
    ["dentist", { room: "2", unheardOf: 1 }, "sala"],
    ["timeOff", { startDate: "2026-05-04", endDate: "2026-05-04", dentistId: null }, "04/05/2026"],
    ["appointment", null, ""],
  ])("puts %s %j in words", (entity, details, words) => {
    expect(describeDetails(entity, details)).toBe(words);
  });
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("history and days off", () => {
  const newUser = (role: "ADMIN" | "PATIENT" | "DENTIST", name: string) =>
    prisma.user.create({ data: { name, email: `${randomUUID()}@test.local`, role } });
  const newDentist = async (name: string) =>
    prisma.dentist.create({
      data: { specialty: "Geral", workingHours: [], userId: (await newUser("DENTIST", name)).id },
    });
  beforeEach(() => as("ADMIN"));
  afterEach(() => prisma.timeOff.deleteMany());
  afterAll(() => prisma.$disconnect());

  it("says who did what to whom, latest first", async () => {
    const admin = await newUser("ADMIN", "Paula Admin");
    const patient = await prisma.patient.create({
      data: {
        phone: "1",
        dateOfBirth: dateToDb("1990-01-01"),
        userId: (await newUser("PATIENT", "Camila")).id,
      },
    });
    await audit(prisma, admin.id, "create", "patient", patient.id);
    await audit(prisma, null, "update", "patient", patient.id, { fields: ["phone"] });
    const { entries } = await get("entity=patient");
    expect(entries[0]).toMatchObject({
      actor: "Assistente do WhatsApp",
      action: "Alterou",
      entity: "Paciente",
      subject: "Camila",
      details: "telefone",
    });
    expect(entries[1]).toMatchObject({ actor: "Paula Admin", action: "Criou", details: "" });
  });

  it("survives records and people deleted since", async () => {
    await audit(prisma, "gone", "delete", "service", "gone");
    expect((await get("entity=service")).entries[0]).toMatchObject({
      actor: "Usuário removido",
      subject: null,
    });
    const colleague = await newDentist("Dr. Caio");
    await audit(prisma, "gone", "delete", "timeOff", "gone", { dentistId: colleague.id });
    expect((await get("entity=timeOff")).entries[0].subject).toBe("Dr. Caio");
  });

  it("pages through older changes without repeating any", async () => {
    await prisma.auditLog.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        action: "update",
        entity: "conversation",
        entityId: String(i),
      })),
    });
    const [first, second] = [
      await get("entity=conversation"),
      await get("entity=conversation&page=2"),
    ];
    expect(first.entries).toHaveLength(50);
    expect(first.more).toBe(true);
    const seen = new Set([...first.entries, ...second.entries].map((e) => e.id));
    expect(seen.size).toBe(50 + second.entries.length);
  });

  it.each(["RECEPTIONIST", "DENTIST", "PATIENT"])("is closed to %s", async (role) => {
    as(role);
    expect((await history(new NextRequest("http://localhost/api/history"))).status).toBe(403);
  });

  it("shows professionals their own days off and the clinic's, not a colleague's", async () => {
    const [own, colleague] = [await newDentist("Dra. Ana"), await newDentist("Dr. Beto")];
    const day = addDays(clinicToday(), 10);
    const add = async (dentistId: string | null) => {
      const body = JSON.stringify({ dentistId, startDate: day, endDate: day });
      const res = await addTimeOff(
        new NextRequest("http://localhost/api", { method: "POST", body })
      );
      return (await res.json()).id as string;
    };
    const [mine, theirs, everyones] = [await add(own.id), await add(colleague.id), await add(null)];
    const seen = async () =>
      (await (await listTimeOff()).json()).map((t: { id: string }) => t.id).sort();

    as("DENTIST", own.userId);
    expect(await seen()).toEqual([mine, everyones].sort());
    const request = new NextRequest("http://localhost/api", { method: "DELETE" });
    const params = { params: Promise.resolve({ id: mine }) };
    expect((await removeTimeOff(request, params)).status).toBe(403);

    as("ADMIN");
    expect(await seen()).toEqual([mine, theirs, everyones].sort());
    expect((await removeTimeOff(request, params)).status).toBe(200);
    expect((await get("entity=timeOff")).entries[0].details).toBe(
      day.split("-").reverse().join("/")
    );
  });
});
