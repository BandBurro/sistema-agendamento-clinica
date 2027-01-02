/** @jest-environment node */
/** Sign-up, account recovery and secrets against a real PostgreSQL. Needs TEST_DATABASE_URL. */
import { createHash, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { POST as forgot } from "@/app/api/auth/forgot-password/route";
import { POST as register } from "@/app/api/auth/register/route";
import { POST as reset } from "@/app/api/auth/reset-password/route";
import { GET as reminders } from "@/app/api/cron/reminders/route";
import { POST as createPatient } from "@/app/api/patients/route";
import { PATCH as updateUser } from "@/app/api/users/[id]/route";
import { auth } from "@/auth";
import { PRIVACY_VERSION } from "@/lib/privacy-notice";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { createFirstAdmin } from "@/modules/first-admin";
import { canSendEmail, sendPasswordResetEmail, sendVerificationEmail } from "@/services/email";

const background: Promise<unknown>[] = [];
jest.mock("next/server", () => ({
  ...jest.requireActual("next/server"),
  after: (work: () => Promise<unknown>) => background.push(work()),
}));
jest.mock("@/auth", () => ({ auth: jest.fn() }));
jest.mock("@/services/email", () => ({
  canSendEmail: jest.fn(),
  sendVerificationEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
}));

const resetMail = sendPasswordResetEmail as jest.Mock;
const verifyMail = sendVerificationEmail as jest.Mock;

const post = (body: object, ip = randomUUID()) =>
  new NextRequest("http://localhost/api", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "x-forwarded-for": ip },
  });
const newUser = async (data: object = {}) => {
  const email = `${randomUUID()}@test.local`;
  const password = await bcrypt.hash("Antiga123", 4);
  const user = await prisma.user.create({ data: { email, name: "Teste", password, ...data } });
  return { ...user, email };
};
const askLink = async (email: string) => {
  const res = await forgot(post({ email }));
  await Promise.all(background);
  return res;
};
const form = () => ({
  name: "Maria Teste",
  email: `${randomUUID()}@test.local`,
  password: "Senha1234",
  confirmPassword: "Senha1234",
  phone: "11999990000",
  dateOfBirth: "1990-01-01",
  acceptedPrivacy: true,
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("accounts", () => {
  it("creates a clinic's first admin once, with a link to choose the password", async () => {
    const undo = new Error("undo");
    const person = { name: "Dona Clínica", email: `${randomUUID()}@test.local` };
    const run = prisma.$transaction(async (tx) => {
      const create = (who = person) => createFirstAdmin(tx, who, "https://clinica.test");
      const other = await tx.user.create({
        data: { name: "Outra", email: `${randomUUID()}@test.local` },
      });
      // Other tests leave admins behind; undone with the rest
      await tx.user.updateMany({ where: { role: "ADMIN" }, data: { role: "RECEPTIONIST" } });

      await expect(create({ ...person, email: "x" })).rejects.toThrow("Email inválido.");
      await expect(create({ ...person, email: other.email! })).rejects.toThrow("not an admin");
      const first = await create();
      const second = new URL(await create());
      expect(second.href).not.toBe(first);
      expect(second.origin + second.pathname).toBe("https://clinica.test/reset-password");

      const admin = await tx.user.findUniqueOrThrow({
        where: { email: person.email },
        omit: { password: false, resetTokenHash: false },
      });
      expect(admin).toMatchObject({ role: "ADMIN", active: true, password: null });
      const token = second.searchParams.get("token")!;
      expect(admin.resetTokenHash).toBe(createHash("sha256").update(token).digest("hex"));
      expect(await tx.auditLog.count({ where: { entityId: admin.id } })).toBe(1);

      await tx.user.update({ where: { id: admin.id }, data: { password: "set" } });
      await expect(create()).rejects.toThrow("already has an admin");
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    background.length = 0;
    (canSendEmail as jest.Mock).mockReturnValue(true);
    verifyMail.mockResolvedValue({});
    (auth as unknown as jest.Mock).mockResolvedValue({ user: { id: "staff", role: "ADMIN" } });
  });
  afterAll(() => prisma.$disconnect());

  it("resets a password once, and marks older sessions as ended", async () => {
    const user = await newUser();
    expect((await askLink(user.email.toUpperCase())).status).toBe(200);
    const token = resetMail.mock.calls[0][2];

    expect((await reset(post({ token, password: "fraca" }))).status).toBe(400);
    expect((await reset(post({ token, password: "NovaSenha1" }))).status).toBe(200);
    expect((await reset(post({ token, password: "OutraSenha1" }))).status).toBe(400);

    const after = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      omit: { password: false },
    });
    expect(await bcrypt.compare("NovaSenha1", after.password!)).toBe(true);
    expect(after.passwordChangedAt).not.toBeNull();
  });

  it("refuses an expired link", async () => {
    const user = await newUser();
    await askLink(user.email);
    await prisma.user.update({ where: { id: user.id }, data: { resetTokenExp: new Date(0) } });
    const token = resetMail.mock.calls[0][2];
    expect((await reset(post({ token, password: "NovaSenha1" }))).status).toBe(400);
  });

  it("answers the same for an unknown email", async () => {
    const res = await askLink(`${randomUUID()}@test.local`);
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(resetMail).not.toHaveBeenCalled();
  });

  it("sends a new confirmation link to an unconfirmed account", async () => {
    const user = await newUser({ active: false, verifyToken: randomUUID() });
    await askLink(user.email);
    expect(verifyMail).toHaveBeenCalledTimes(1);
    expect(resetMail).not.toHaveBeenCalled();
  });

  it("gives an account that staff deactivated no way back in", async () => {
    const user = await newUser({ active: false, verifyToken: randomUUID() });
    await updateUser(post({ active: false }), { params: Promise.resolve({ id: user.id }) });
    await askLink(user.email);
    expect(verifyMail).not.toHaveBeenCalled();
    expect(resetMail).not.toHaveBeenCalled();
  });

  it("refuses sign-up when no email can be sent, before creating anything", async () => {
    (canSendEmail as jest.Mock).mockReturnValue(false);
    const data = form();
    expect((await register(post(data))).status).toBe(503);
    expect(await prisma.user.count({ where: { email: data.email } })).toBe(0);
  });

  it("needs the privacy notice accepted, and keeps which version", async () => {
    const data = form();
    expect((await register(post({ ...data, acceptedPrivacy: false }))).status).toBe(400);
    expect((await register(post(data))).status).toBe(201);
    const patient = await prisma.patient.findFirstOrThrow({
      where: { user: { email: data.email } },
    });
    expect(patient.privacyVersion).toBe(PRIVACY_VERSION);
    expect(patient.privacyVia).toBe("ONLINE");
    expect(patient.privacyAcceptedAt).not.toBeNull();
  });

  it("lets someone sign up again after the email failed", async () => {
    const data = form();
    verifyMail.mockRejectedValueOnce(new Error("smtp down"));
    expect((await register(post(data))).status).toBe(502);
    expect((await register(post(data))).status).toBe(201);
  });

  it("never returns password hashes or tokens", async () => {
    const res = await createPatient(post(form()));
    expect(res.status).toBe(201);
    expect(await res.text()).not.toMatch(/"(password|verifyToken|resetTokenHash)"|\$2[aby]\$/);
  });

  it("counts simultaneous attempts exactly", async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => checkRateLimit(key, 5, 60_000))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.find((r) => !r.allowed)?.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("starts counting again after the window", async () => {
    const key = randomUUID();
    await checkRateLimit(key, 1, -1);
    expect((await checkRateLimit(key, 1, 60_000)).allowed).toBe(true);
  });

  it("refuses reminders in production without a secret", async () => {
    const env = process.env as Record<string, string | undefined>;
    const before = env.NODE_ENV;
    delete env.CRON_SECRET;
    env.NODE_ENV = "production";
    try {
      expect((await reminders(new NextRequest("http://localhost/api"))).status).toBe(503);
    } finally {
      env.NODE_ENV = before;
    }
  });
});
