/**
 * Scheduling contract, version 1.
 *
 * Everything the WhatsApp assistant may ask of a scheduling system, and
 * everything a scheduling system tells the assistant. The assistant imports
 * nothing else about scheduling.
 *
 * - Package A: an internal connector implements SchedulingPort by calling the
 *   appointments, patients and dentists modules.
 * - Package B: a connector implements it by calling the customer's system, and
 *   the same schemas are the request and response bodies of the HTTP API.
 *
 * Rules for this file:
 * - Serializable values only: strings, numbers, booleans, arrays and objects.
 *   No Date. Dates and times are clinic-local wall-clock strings; the clinic's
 *   timezone comes from describe().
 * - No field a WhatsApp conversation does not need. Never medical notes, email
 *   or address.
 * - Depends on zod and nothing else. No Prisma, no Next.js, no other module.
 * - Changes are additive within a version. A breaking change is a new version.
 * - Connectors import this file directly: they need the schemas and
 *   SchedulingError at runtime. It is the assistant module's second public
 *   entry point, beside index.ts.
 *
 * Design notes: docs/assistant-design.md
 */
import { z } from "zod";

export const CONTRACT_VERSION = "1";

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Opaque identifier owned by the scheduling system. Never parsed or guessed. */
export const idSchema = z.string().min(1).max(128);

/** Calendar date in the clinic's timezone: YYYY-MM-DD. */
export const localDateSchema = z.iso.date();

/** Wall-clock time in the clinic's timezone, 24 hours: HH:mm. */
export const localTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");

/** Phone number in E.164: a plus sign, country code, digits only. */
export const phoneSchema = z.string().regex(/^\+[1-9]\d{7,14}$/, "Expected an E.164 phone number");

/**
 * IANA timezone name in Area/Location form, for example America/Sao_Paulo, or
 * UTC. Abbreviations (EST) and offsets (+03:00) are rejected: they do not
 * follow daylight-saving changes, and runtimes disagree on accepting them.
 */
export const timezoneSchema = z
  .string()
  .regex(/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/, "Expected an IANA timezone")
  .refine(isValidTimezone, "Expected an IANA timezone");

/** A point in time, ISO 8601 with an offset. Used for event timestamps only. */
export const instantSchema = z.iso.datetime({ offset: true });

/**
 * Key that makes a write safe to retry. Sending the same key again must return
 * the first result and must not write twice.
 */
export const idempotencyKeySchema = z.string().min(8).max(128);

function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const MAX_SLOT_RANGE_DAYS = 31;

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

/** start and end are HH:mm on the same day, so string order is time order. */
const endsAfterStart = (value: { start: string; end: string }) => value.start < value.end;
const endsAfterStartIssue = { message: "end must be after start", path: ["end"] };

// ---------------------------------------------------------------------------
// What the scheduling system is and what it can do
// ---------------------------------------------------------------------------

export const capabilitiesSchema = z.object({
  /**
   * What book() produces. "pending" means clinic staff must still approve, and
   * the assistant must not tell the patient the appointment is confirmed.
   * "none" means the assistant cannot book and hands the request to a person.
   */
  booking: z.enum(["confirmed", "pending", "none"]),
  reschedule: z.boolean(),
  cancel: z.boolean(),
  confirmAttendance: z.boolean(),
  /** Whether a phone number unknown to the clinic can be registered over WhatsApp. */
  registerPatient: z.boolean(),
  /** Whether a patient can ask to be told when a time before theirs frees up. */
  earlierTime: z.boolean().optional(),
});

export const schedulingInfoSchema = z.object({
  contractVersion: z.literal(CONTRACT_VERSION),
  clinic: z.object({
    name: z.string().min(1),
    timezone: timezoneSchema,
  }),
  capabilities: capabilitiesSchema,
  /**
   * The privacy notice a new patient must accept before the assistant registers
   * them. Without it, the assistant registers people without asking.
   */
  privacyNotice: z
    .object({ url: z.url({ protocol: /^https?$/ }), version: z.string().min(1).max(64) })
    .optional(),
});

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export const patientSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
});

export const professionalSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  specialty: z.string().nullable(),
});

/** A bookable interval for one professional, in clinic-local time. */
export const slotSchema = z
  .object({
    professionalId: idSchema,
    date: localDateSchema,
    start: localTimeSchema,
    end: localTimeSchema,
  })
  .refine(endsAfterStart, endsAfterStartIssue);

/**
 * Status vocabulary of the contract. Each connector maps its own statuses to
 * these; the assistant never sees the scheduling system's own names.
 */
export const appointmentStatusSchema = z.enum([
  "pending",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
]);

export const appointmentSchema = z.object({
  id: idSchema,
  patientId: idSchema,
  professional: professionalSchema,
  date: localDateSchema,
  start: localTimeSchema,
  end: localTimeSchema,
  status: appointmentStatusSchema,
  /** True once the patient has said they will attend. */
  attendanceConfirmed: z.boolean(),
});

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export const findPatientsByPhoneInputSchema = z.object({
  phone: phoneSchema,
});

export const registerPatientInputSchema = z.object({
  name: z.string().min(2).max(120),
  phone: phoneSchema,
  dateOfBirth: localDateSchema.optional(),
  /** The version of describe().privacyNotice they were sent and accepted. Absent: nobody asked. */
  acceptedPrivacyVersion: z.string().min(1).max(64).optional(),
  idempotencyKey: idempotencyKeySchema,
});

export const findSlotsInputSchema = z
  .object({
    /** Omit to search every professional. */
    professionalId: idSchema.optional(),
    from: localDateSchema,
    to: localDateSchema,
    /** Only slots starting at or after this time of day. */
    startsFrom: localTimeSchema.optional(),
    /** Only slots starting before this time of day. */
    startsBefore: localTimeSchema.optional(),
    limit: z.number().int().min(1).max(50).default(10),
  })
  .refine((value) => value.from <= value.to, {
    message: "to must not be before from",
    path: ["to"],
  })
  .refine((value) => daysBetween(value.from, value.to) <= MAX_SLOT_RANGE_DAYS, {
    message: `Range must be ${MAX_SLOT_RANGE_DAYS} days or less`,
    path: ["to"],
  });

export const bookInputSchema = z
  .object({
    patientId: idSchema,
    professionalId: idSchema,
    date: localDateSchema,
    start: localTimeSchema,
    end: localTimeSchema,
    note: z.string().max(500).optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .refine(endsAfterStart, endsAfterStartIssue);

export const listAppointmentsInputSchema = z.object({
  patientId: idSchema,
  /** Only appointments on or after this date. Omit for today onward. */
  from: localDateSchema.optional(),
  statuses: z.array(appointmentStatusSchema).min(1).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

export const rescheduleInputSchema = z
  .object({
    appointmentId: idSchema,
    /** The connector must reject the call if the appointment is not this patient's. */
    patientId: idSchema,
    /** Omit to keep the same professional. */
    professionalId: idSchema.optional(),
    date: localDateSchema,
    start: localTimeSchema,
    end: localTimeSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .refine(endsAfterStart, endsAfterStartIssue);

export const cancelInputSchema = z.object({
  appointmentId: idSchema,
  /** The connector must reject the call if the appointment is not this patient's. */
  patientId: idSchema,
  reason: z.string().max(500).optional(),
  idempotencyKey: idempotencyKeySchema,
});

export const confirmAttendanceInputSchema = z.object({
  appointmentId: idSchema,
  /** The connector must reject the call if the appointment is not this patient's. */
  patientId: idSchema,
  idempotencyKey: idempotencyKeySchema,
});

export const askEarlierTimeInputSchema = z.object({
  appointmentId: idSchema,
  /** The connector must reject the call if the appointment is not this patient's. */
  patientId: idSchema,
  /** False takes the request back. */
  wanted: z.boolean(),
  idempotencyKey: idempotencyKeySchema,
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The first four codes match the DomainError codes the business modules throw.
 * UNSUPPORTED: the capability is off for this clinic.
 * UNAVAILABLE: the scheduling system could not be reached; safe to retry.
 */
export const schedulingErrorCodeSchema = z.enum([
  "NOT_FOUND",
  "FORBIDDEN",
  "INVALID",
  "CONFLICT",
  "UNSUPPORTED",
  "UNAVAILABLE",
]);

/** Error body of the HTTP API. */
export const schedulingErrorBodySchema = z.object({
  code: schedulingErrorCodeSchema,
  message: z.string(),
});

export type SchedulingErrorCode = z.infer<typeof schedulingErrorCodeSchema>;

/** The only error a SchedulingPort method may throw. */
export class SchedulingError extends Error {
  readonly code: SchedulingErrorCode;

  constructor(code: SchedulingErrorCode, message: string) {
    super(message);
    this.name = "SchedulingError";
    this.code = code;
  }

  /** True when trying the same call again later can succeed. */
  get retryable(): boolean {
    return this.code === "UNAVAILABLE";
  }
}

// ---------------------------------------------------------------------------
// Events: what the scheduling system tells the assistant
// ---------------------------------------------------------------------------

/** Who caused the change. The assistant does not announce its own actions twice. */
export const eventActorSchema = z.enum(["staff", "patient", "assistant", "system"]);

/** Appointment as carried by an event: enough to write a message without calling back. */
export const eventAppointmentSchema = appointmentSchema.omit({ patientId: true }).extend({
  patient: patientSchema.extend({ phone: phoneSchema }),
});

const eventBase = {
  /** Unique per event. Receiving the same id twice must have no second effect. */
  id: idSchema,
  occurredAt: instantSchema,
  actor: eventActorSchema,
  /** The appointment as it is after the change. */
  appointment: eventAppointmentSchema,
  /**
   * Status before the change, or null when the appointment was just created.
   * Status changes can go backwards (a confirmed appointment can return to
   * pending), so the assistant decides what to say from both statuses.
   */
  previousStatus: appointmentStatusSchema.nullable(),
};

export const schedulingEventSchema = z.discriminatedUnion("type", [
  /** Now waiting for staff approval: newly created, or moved back to pending. */
  z.object({ type: z.literal("appointment.requested"), ...eventBase }),
  /** Now confirmed: approved by staff, created already confirmed, or moved back from in progress. */
  z.object({ type: z.literal("appointment.confirmed"), ...eventBase }),
  /** Date, time or professional changed. */
  z.object({
    type: z.literal("appointment.rescheduled"),
    ...eventBase,
    previous: z.object({
      professionalId: idSchema,
      date: localDateSchema,
      start: localTimeSchema,
      end: localTimeSchema,
    }),
  }),
  z.object({ type: z.literal("appointment.cancelled"), ...eventBase }),
  z.object({ type: z.literal("appointment.completed"), ...eventBase }),
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Capabilities = z.infer<typeof capabilitiesSchema>;
export type SchedulingInfo = z.infer<typeof schedulingInfoSchema>;
export type Patient = z.infer<typeof patientSchema>;
export type Professional = z.infer<typeof professionalSchema>;
export type Slot = z.infer<typeof slotSchema>;
export type AppointmentStatus = z.infer<typeof appointmentStatusSchema>;
export type Appointment = z.infer<typeof appointmentSchema>;

// Inputs use z.input so a caller may leave out fields that have a default.
export type FindPatientsByPhoneInput = z.input<typeof findPatientsByPhoneInputSchema>;
export type RegisterPatientInput = z.input<typeof registerPatientInputSchema>;
export type FindSlotsInput = z.input<typeof findSlotsInputSchema>;
export type BookInput = z.input<typeof bookInputSchema>;
export type ListAppointmentsInput = z.input<typeof listAppointmentsInputSchema>;
export type RescheduleInput = z.input<typeof rescheduleInputSchema>;
export type CancelInput = z.input<typeof cancelInputSchema>;
export type ConfirmAttendanceInput = z.input<typeof confirmAttendanceInputSchema>;
export type AskEarlierTimeInput = z.input<typeof askEarlierTimeInputSchema>;

export type EventActor = z.infer<typeof eventActorSchema>;
export type EventAppointment = z.infer<typeof eventAppointmentSchema>;
export type SchedulingEvent = z.infer<typeof schedulingEventSchema>;

// ---------------------------------------------------------------------------
// The port
// ---------------------------------------------------------------------------

/**
 * One scheduling system, already bound to one clinic. A connector is built per
 * clinic, so no method takes a clinic id and no call can cross clinics.
 *
 * Every method parses its input with the matching schema, returns values that
 * satisfy the matching schema, and throws only SchedulingError.
 */
export interface SchedulingPort {
  /** Clinic name, timezone and capabilities. Safe to cache. */
  describe(): Promise<SchedulingInfo>;

  /**
   * Patients registered under this phone number. May return more than one: a
   * parent and a child can share a number. An empty list means unknown number.
   */
  findPatientsByPhone(input: FindPatientsByPhoneInput): Promise<Patient[]>;

  /** UNSUPPORTED unless capabilities.registerPatient is true. */
  registerPatient(input: RegisterPatientInput): Promise<Patient>;

  /** Professionals who currently take appointments. */
  listProfessionals(): Promise<Professional[]>;

  /**
   * Free slots, earliest first. The scheduling system decides slot length,
   * working hours and what counts as taken; the assistant only asks.
   */
  findSlots(input: FindSlotsInput): Promise<Slot[]>;

  /**
   * CONFLICT if the slot was taken in the meantime. The returned status is
   * "confirmed" or "pending", matching capabilities.booking.
   */
  book(input: BookInput): Promise<Appointment>;

  /** The patient's appointments, earliest first. */
  listAppointments(input: ListAppointmentsInput): Promise<Appointment[]>;

  /** FORBIDDEN if the appointment is not this patient's or clinic policy forbids it. */
  reschedule(input: RescheduleInput): Promise<Appointment>;

  /** FORBIDDEN if the appointment is not this patient's or clinic policy forbids it. */
  cancel(input: CancelInput): Promise<Appointment>;

  /** Records that the patient will attend. Does not change the status. */
  confirmAttendance(input: ConfirmAttendanceInput): Promise<Appointment>;

  /**
   * UNSUPPORTED unless capabilities.earlierTime is true. Staff offer a time if
   * one frees up; the appointment stays as it is, and asking twice changes nothing.
   */
  askEarlierTime(input: AskEarlierTimeInput): Promise<Appointment>;
}
