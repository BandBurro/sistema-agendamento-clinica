/** @jest-environment node */
/** The message queue against a real PostgreSQL and a fake WhatsApp. Needs TEST_DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { addDays, clinicNow, dateToDb, timeToDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import {
  ATTENDANCE_QUESTION,
  deliverNotifications,
  queueAppointmentNews,
  queueReminders,
} from "@/services/notification";
import type { AppointmentWithRelations } from "@/types";

const INCLUDE = { patient: { include: { user: true } }, dentist: { include: { user: true } } };
const HOUR = 60 * 60_000;
const now = new Date("2027-03-10T12:00:00Z");
const later = (ms: number) => ({ now: () => new Date(Date.now() + ms) });
const whatsapp = jest.fn();
const original = process.env;

const account = (name: string) => ({
  create: { email: `${randomUUID()}@test.local`, name, password: "x" },
});
async function appointment(status: "SCHEDULED" | "REQUESTED" | "CANCELLED" = "SCHEDULED") {
  const row = await prisma.appointment.create({
    data: {
      date: dateToDb(addDays(clinicNow(now).date, 1)),
      startTime: timeToDb("09:00"),
      endTime: timeToDb("10:00"),
      status,
      patient: {
        create: { phone: "5511999990000", dateOfBirth: new Date(0), user: account("Maria") },
      },
      dentist: { create: { specialty: "Geral", workingHours: [], user: account("Dra. Ana") } },
    },
    include: INCLUDE,
  });
  return row as unknown as AppointmentWithRelations;
}
const news = (a: AppointmentWithRelations, statusChanged = true) =>
  prisma.$transaction((tx) => queueAppointmentNews(tx, a, { statusChanged }));
const rows = (a: { id: string }) =>
  prisma.notification.findMany({ where: { appointmentId: a.id }, orderBy: { createdAt: "asc" } });
const sentTexts = () => whatsapp.mock.calls.map(([, init]) => JSON.parse(init.body).text);

(process.env.TEST_DATABASE_URL ? describe : describe.skip)("notifications", () => {
  beforeEach(async () => {
    process.env = { ...original, EVOLUTION_API_URL: "http://wa.test", EVOLUTION_API_KEY: "k" };
    await prisma.notification.deleteMany();
    await prisma.appointment.deleteMany();
    whatsapp.mockReset().mockImplementation(async () => Response.json({ key: { id: "wa" } }));
    global.fetch = whatsapp;
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterAll(async () => {
    process.env = original;
    await prisma.$disconnect();
  });

  it("sends the news once, even with several workers", async () => {
    const a = await appointment();
    await news(a);
    await Promise.all([1, 2, 3, 4].map(() => deliverNotifications(later(0))));
    expect(whatsapp).toHaveBeenCalledTimes(1);
    expect(sentTexts()[0]).toContain("Consulta Confirmada");
    expect(await rows(a)).toMatchObject([{ status: "SENT", attempts: 1 }]);
  });

  it("does not ask a question nobody will read, even when it was queued earlier", async () => {
    const reminder = `Lembrete da sua consulta. ${ATTENDANCE_QUESTION}`;
    const paused = "5511988887777";
    await prisma.assistantConversation.deleteMany({ where: { phone: paused } });
    await prisma.notification.createMany({
      data: [paused, "5511988886666"].map((phone) => ({ phone, message: reminder })),
    });
    // Handed to staff after the reminder was queued
    await prisma.assistantConversation.create({
      data: { phone: paused, pausedUntil: new Date(Date.now() + HOUR) },
    });
    await deliverNotifications(later(0));
    expect(sentTexts().sort()).toEqual(["Lembrete da sua consulta.", reminder]);
  });

  it("retries after a failure, and does not call it sent meanwhile", async () => {
    whatsapp.mockResolvedValueOnce(new Response("down", { status: 500 }));
    const a = await appointment();
    await news(a);
    expect(await deliverNotifications(later(0))).toMatchObject({ sent: 0, retrying: 1 });
    expect(await rows(a)).toMatchObject([{ status: "PENDING", sentAt: null }]);
    // Not due yet, then due
    expect(await deliverNotifications(later(1000))).toMatchObject({ sent: 0 });
    expect(await deliverNotifications(later(2 * 60_000))).toMatchObject({ sent: 1 });
    expect(await rows(a)).toMatchObject([{ status: "SENT", lastError: null }]);
  });

  it("gives up in the end and records why", async () => {
    whatsapp.mockImplementation(async () => new Response("down", { status: 500 }));
    const a = await appointment();
    await news(a);
    for (let i = 0; i < 6; i++) await deliverNotifications(later(i * 3 * HOUR));
    expect(whatsapp).toHaveBeenCalledTimes(5);
    expect(await rows(a)).toMatchObject([
      { status: "FAILED", lastError: expect.stringContaining("500") },
    ]);
  });

  it("never calls a message sent when WhatsApp is not configured", async () => {
    delete process.env.EVOLUTION_API_KEY;
    const a = await appointment();
    await news(a);
    expect(await deliverNotifications(later(0))).toMatchObject({ sent: 0, skipped: 1 });
    expect(await rows(a)).toMatchObject([{ status: "SKIPPED", sentAt: null }]);
  });

  it("drops waiting news that a later change made wrong", async () => {
    const a = await appointment();
    await news(a);
    await news({ ...a, status: "CANCELLED" });
    await deliverNotifications(later(0));
    expect(sentTexts()).toEqual([expect.stringContaining("Cancelado")]);
  });

  it("tells the new time when an appointment moves before its news went out", async () => {
    const a = await appointment();
    await news(a);
    await news({ ...a, startTime: timeToDb("15:00") }, false);
    await deliverNotifications(later(0));
    expect(sentTexts()).toEqual([expect.stringContaining("15:00")]);
  });

  it("stays silent about a move once the news went out", async () => {
    const a = await appointment();
    await news(a);
    await deliverNotifications(later(0));
    await news(a, false);
    expect(await deliverNotifications(later(0))).toMatchObject({ sent: 0 });
  });

  it("queues one reminder per scheduled appointment, however often it runs", async () => {
    const a = await appointment();
    await appointment("REQUESTED");
    expect(await queueReminders(now)).toEqual({ date: "2027-03-11", queued: 1 });
    expect(await queueReminders(now)).toMatchObject({ queued: 0 });
    expect(await rows(a)).toHaveLength(1);
  });

  it("asks for an answer only where the assistant can read it", async () => {
    const a = await appointment();
    await queueReminders(now);
    expect((await rows(a))[0].message).not.toContain("SIM");
    const b = await appointment();
    await queueReminders(now, { askAttendance: true });
    expect((await rows(b))[0].message).toContain("Responda *SIM*");
  });

  it.each([
    ["a person is handling the conversation", 1, false],
    ["the pause is over", -1, true],
  ])("when %s, asks for an answer: %s", async (_, hours, asks) => {
    // The same mobile, as WhatsApp may write it: without the ninth digit
    const conversation = await prisma.assistantConversation.create({
      data: { phone: "551199990000", pausedUntil: new Date(now.getTime() + hours * HOUR) },
    });
    const a = await appointment();
    await queueReminders(now, { askAttendance: true });
    await prisma.assistantConversation.delete({ where: { id: conversation.id } });
    expect((await rows(a))[0].message.includes("SIM")).toBe(asks);
  });

  it("means the clinic's tomorrow, not the server's", async () => {
    await appointment();
    // 22:00 on the 10th in São Paulo is already the 11th in UTC
    expect(await queueReminders(new Date("2027-03-11T01:00:00Z"))).toEqual({
      date: "2027-03-11",
      queued: 1,
    });
  });

  it("never sends a reminder on the day itself", async () => {
    const a = await appointment();
    await queueReminders(now);
    await prisma.notification.updateMany({ data: { nextAttemptAt: now } });
    await deliverNotifications({ now: () => new Date("2027-03-11T11:00:00Z") });
    expect(whatsapp).not.toHaveBeenCalled();
    expect(await rows(a)).toMatchObject([{ status: "SKIPPED" }]);
  });
});
