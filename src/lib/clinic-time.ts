/**
 * Clinic-local dates and times as plain strings: "YYYY-MM-DD" and "HH:mm".
 */
export const CLINIC_TIMEZONE = process.env.NEXT_PUBLIC_CLINIC_TIMEZONE || "America/Sao_Paulo";

const WEEKDAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;

/** The clinic's wall clock at this instant, whatever timezone the server runs in. */
export function clinicNow(now: Date, timeZone = CLINIC_TIMEZONE): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** The instant a clinic date and time stand for. */
export function toInstant(date: string, time: string): Date {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  // How far the clinic's clock is from UTC around then
  const there = clinicNow(new Date(asUtc));
  return new Date(2 * asUtc - Date.parse(`${there.date}T${there.time}:00Z`));
}

/** Today's date at the clinic, "YYYY-MM-DD". */
export const clinicToday = () => clinicNow(new Date()).date;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string) {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** The Monday that starts this date's week. */
export const mondayOf = (date: string) =>
  addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

const FIXED_HOLIDAYS = new Set([
  "01-01",
  "04-21",
  "05-01",
  "09-07",
  "10-12",
  "11-02",
  "11-15",
  "11-20",
  "12-25",
]);

/** Easter Sunday (Gregorian computus). */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const d = b - Math.floor(b / 4) - Math.floor((8 * b + 13) / 25) + 19 * a + 15;
  const h = d % 30;
  const i = h - Math.floor(h / 28) * (1 - Math.floor(29 / (h + 1)) * Math.floor((21 - a) / 11));
  const j = (year + Math.floor(year / 4) + i + 2 - b + Math.floor(b / 4)) % 7;
  const l = i - j;
  const month = 3 + Math.floor((l + 40) / 44);
  const day = l + 28 - 31 * Math.floor(month / 4);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Brazilian national holidays, including Good Friday. Not state or city ones. */
export function isNationalHoliday(date: string): boolean {
  return (
    FIXED_HOLIDAYS.has(date.slice(5)) || date === addDays(easter(Number(date.slice(0, 4))), -2)
  );
}

export function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function fromMinutes(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// Database columns hold the clinic's wall clock in their UTC fields, so neither
// the server's nor the browser's timezone can shift an appointment.

export const dateToDb = (date: string) => new Date(`${date}T00:00:00Z`);
export const dateFromDb = (value: Date) => value.toISOString().slice(0, 10);
export const timeToDb = (time: string) => new Date(`1970-01-01T${time}:00Z`);
export const timeFromDb = (value: Date) =>
  fromMinutes(value.getUTCHours() * 60 + value.getUTCMinutes());
