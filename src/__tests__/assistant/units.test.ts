/** @jest-environment node */
import {
  addDays,
  clinicNow,
  isNationalHoliday,
  timeFromDb,
  timeToDb,
  weekdayOf,
} from "@/lib/clinic-time";
import { getAppointmentDateTime, utcTimeToLocal } from "@/lib/time";
import { phoneVariants } from "@/lib/phone";
import { freeSlots } from "@/modules/appointments/rules";
import { parseEvolutionWebhook } from "@/services/evolution-webhook";

describe("clinic time", () => {
  it("uses the clinic's date, not UTC's, late in the evening", () => {
    expect(clinicNow(new Date("2027-01-05T01:30:00Z"))).toEqual({
      date: "2027-01-04",
      time: "22:30",
    });
    expect(clinicNow(new Date("2027-01-05T03:00:00Z"))).toEqual({
      date: "2027-01-05",
      time: "00:00",
    });
  });

  it("handles month ends, weekdays and the database round trip", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(weekdayOf("2027-01-04")).toBe("MONDAY");
    expect(timeFromDb(timeToDb("09:30"))).toBe("09:30");
  });
});

describe("appointment times", () => {
  it("shows the stored wall clock in whatever timezone this runs", () => {
    const stored = timeToDb("17:00");
    expect(stored.toISOString()).toBe("1970-01-01T17:00:00.000Z");
    expect(utcTimeToLocal(stored).getHours()).toBe(17);
    expect(getAppointmentDateTime("2027-01-06T00:00:00Z", stored)).toEqual(
      new Date(2027, 0, 6, 17)
    );
  });
});

describe("isNationalHoliday", () => {
  it.each([
    "2027-01-01",
    "2026-12-25",
    "2024-03-29",
    "2025-04-18",
    "2026-04-03",
    "2027-03-26",
    "2038-04-23",
  ])("closes on %s", (date) => expect(isNationalHoliday(date)).toBe(true));
  it.each(["2027-01-04", "2026-04-02", "2026-04-05"])("opens on %s", (date) =>
    expect(isNationalHoliday(date)).toBe(false)
  );
});

describe("phoneVariants", () => {
  it("matches a mobile with and without country code and ninth digit", () => {
    const all = ["5511987654321", "11987654321", "551187654321", "1187654321"].sort();
    expect(phoneVariants("+5511987654321").sort()).toEqual(all);
    expect(phoneVariants("+551187654321").sort()).toEqual(all);
  });

  it("does not invent a ninth digit for landlines or foreign numbers", () => {
    expect(phoneVariants("+551133334444")).toEqual(["551133334444", "1133334444"]);
    expect(phoneVariants("+14155550123")).toEqual(["14155550123"]);
  });
});

describe("freeSlots", () => {
  const workingHours = [
    { day: "MONDAY", start: "08:00", end: "12:00" },
    { day: "MONDAY", start: "13:00", end: "15:30" },
  ];
  const starts = (extra = {}) =>
    freeSlots({ date: "2027-01-04", workingHours, booked: [], slotMinutes: 60, ...extra }).map(
      (s) => s.start
    );

  it("offers whole slots inside working hours only", () => {
    expect(starts()).toEqual(["08:00", "09:00", "10:00", "11:00", "13:00", "14:00"]);
    expect(starts({ date: "2027-01-05" })).toEqual([]);
  });

  it("drops partly booked slots, keeps ones that only touch, and respects notBefore", () => {
    expect(starts({ booked: [{ start: "09:30", end: "10:30" }] })).toEqual([
      "08:00",
      "11:00",
      "13:00",
      "14:00",
    ]);
    expect(starts({ notBefore: "10:01" })).toEqual(["11:00", "13:00", "14:00"]);
  });
});

describe("parseEvolutionWebhook", () => {
  const now = new Date("2027-01-04T12:00:00Z");
  const event = (data: object = {}, top: object = {}) => ({
    event: "messages.upsert",
    instance: "clinica",
    data: {
      key: { id: "ABC", remoteJid: "5511987654321@s.whatsapp.net", fromMe: false },
      message: { conversation: " Oi " },
      messageType: "conversation",
      messageTimestamp: now.getTime() / 1000,
      ...data,
    },
    ...top,
  });
  const parse = (body: unknown) => parseEvolutionWebhook(body, "clinica", now);

  it("reads a text message", () => {
    expect(parse(event())).toEqual([
      { providerMessageId: "ABC", phone: "5511987654321", text: "Oi" },
    ]);
  });

  it("reads the phone behind a hidden (@lid) id, and captions", () => {
    const [message] = parse(
      event({
        key: { id: "A", remoteJid: "123@lid", remoteJidAlt: "5511987654321@s.whatsapp.net" },
        message: { imageMessage: { caption: "meu dente" } },
        messageType: "imageMessage",
      })
    );
    expect(message).toMatchObject({ phone: "5511987654321", text: "meu dente" });
  });

  it("reports audio as unreadable instead of dropping it", () => {
    expect(
      parse(event({ message: { audioMessage: {} }, messageType: "audioMessage" }))[0].text
    ).toBeNull();
  });

  it.each([
    [
      "our own message",
      event({ key: { id: "A", remoteJid: "5511987654321@s.whatsapp.net", fromMe: true } }),
    ],
    ["a group", event({ key: { id: "A", remoteJid: "123-456@g.us" } })],
    ["a status post", event({ key: { id: "A", remoteJid: "status@broadcast" } })],
    ["a hidden id with no phone", event({ key: { id: "A", remoteJid: "123@lid" } })],
    ["a reaction", event({ message: { reactionMessage: {} }, messageType: "reactionMessage" })],
    ["an old message", event({ messageTimestamp: now.getTime() / 1000 - 3600 })],
    ["another event", event({}, { event: "connection.update" })],
    ["another instance", event({}, { instance: "outra" })],
    ["garbage", { hello: 1 }],
    ["nothing", null],
  ])("ignores %s", (_, body) => {
    expect(parse(body)).toEqual([]);
  });
});
