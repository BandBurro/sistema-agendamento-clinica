/**
 * Package B: the customer's own scheduling system, reached over the HTTP form
 * of the contract. Their system, or a small adapter in front of it, serves it.
 */
import { z } from "zod";
import { CLINIC_TIMEZONE } from "@/lib/clinic-time";
import { reportError } from "@/lib/report-error";
import {
  appointmentSchema,
  patientSchema,
  professionalSchema,
  SchedulingError,
  schedulingErrorBodySchema,
  schedulingInfoSchema,
  slotSchema,
  type SchedulingPort,
} from "@/modules/assistant/contract";
import { HTTP_ROUTES } from "./http";

export interface RestConnectorOptions {
  /** Up to and including the version, "https://agenda.example.com/v1". */
  url: string;
  key: string;
  timeoutMs?: number;
}

const unavailable = () => new SchedulingError("UNAVAILABLE", "Scheduling is unavailable");

export function createRestConnector(options: RestConnectorOptions): SchedulingPort {
  const base = new URL(options.url.replace(/\/+$/, ""));
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (base.protocol !== "https:" && !local) {
    throw new Error("SCHEDULING_API_URL must use https");
  }

  async function call<T extends z.ZodType>(
    name: keyof SchedulingPort,
    result: T,
    input: object = {}
  ): Promise<z.output<T>> {
    const [method, template] = HTTP_ROUTES[name].split(" ");
    const { appointmentId, ...rest } = input as Record<string, unknown>;
    let url = base.href + template.replace("{id}", encodeURIComponent(String(appointmentId)));
    if (method === "GET") {
      const given = Object.entries(rest).filter(([, value]) => value !== undefined);
      const query = new URLSearchParams(given.map(([key, value]) => [key, String(value)]));
      if (given.length) url += `?${query}`;
    }

    const send = () =>
      fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${options.key}`,
          ...(method === "POST" && { "Content-Type": "application/json" }),
        },
        ...(method === "POST" && { body: JSON.stringify(rest) }),
        // Following one could hand the key to another server
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });

    let response: Response;
    try {
      response = await send();
      if (response.status >= 500 && response.status !== 501) throw new Error("server error");
    } catch {
      // Safe to repeat: reads change nothing and writes carry an idempotency key
      try {
        response = await send();
      } catch (err) {
        reportError("customer scheduling", err, { name });
        throw unavailable();
      }
    }

    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const refusal = schedulingErrorBodySchema.safeParse(body);
      if (refusal.success) throw new SchedulingError(refusal.data.code, refusal.data.message);
      reportError("customer scheduling", new Error(`status ${response.status}`), { name });
      throw unavailable();
    }
    const parsed = result.safeParse(body);
    if (!parsed.success) {
      reportError("customer scheduling", new Error("answer does not follow the contract"), {
        name,
        problems: parsed.error.issues.map((i) => i.path.join(".")),
      });
      throw unavailable();
    }
    return parsed.data;
  }

  /** The other system checks ownership; this catches it answering for someone else. */
  function belongsTo(patientId: string, appointments: { patientId: string }[]) {
    if (appointments.some((a) => a.patientId !== patientId)) {
      reportError("customer scheduling", new Error("answer is about another patient"));
      throw unavailable();
    }
  }
  async function change(
    name: "book" | "reschedule" | "cancel" | "confirmAttendance" | "askEarlierTime",
    input: { patientId: string }
  ) {
    const appointment = await call(name, appointmentSchema, input);
    belongsTo(input.patientId, [appointment]);
    return appointment;
  }

  return {
    describe: async () => {
      const info = await call("describe", schedulingInfoSchema);
      if (info.clinic.timezone !== CLINIC_TIMEZONE) {
        // "Tomorrow at 9" would mean two different things
        reportError("customer scheduling", new Error("NEXT_PUBLIC_CLINIC_TIMEZONE differs"));
        throw unavailable();
      }
      return info;
    },
    findPatientsByPhone: (input) => call("findPatientsByPhone", z.array(patientSchema), input),
    registerPatient: (input) => call("registerPatient", patientSchema, input),
    listProfessionals: () => call("listProfessionals", z.array(professionalSchema)),
    findSlots: (input) => call("findSlots", z.array(slotSchema), input),
    listAppointments: async (input) => {
      const appointments = await call("listAppointments", z.array(appointmentSchema), input);
      belongsTo(input.patientId, appointments);
      return appointments;
    },
    book: (input) => change("book", input),
    reschedule: (input) => change("reschedule", input),
    cancel: (input) => change("cancel", input),
    confirmAttendance: (input) => change("confirmAttendance", input),
    askEarlierTime: (input) => change("askEarlierTime", input),
  };
}
