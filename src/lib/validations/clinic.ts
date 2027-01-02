import { z } from "zod";
import { isDate, isTime } from "@/modules/appointments/rules";
import { passwordSchema } from "./auth";

/** The first problem in words, for the person filling the form. */
export const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "Dados inválidos.";

const required = (label: string) =>
  z.string(`${label} é obrigatório.`).trim().min(1, `${label} é obrigatório.`);
const optionalText = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v || null);
const time = z.string("Horário inválido.").refine(isTime, "Horário inválido.");
const date = z.string("Data inválida.").refine(isDate, "Data inválida.");
const email = z.string("Email inválido.").trim().email("Email inválido.");

const patientFields = z.object({
  name: required("Nome"),
  email: z
    .union([z.literal("").transform(() => null), email])
    .nullish()
    .transform((v) => v ?? null),
  password: z
    .union([z.literal("").transform(() => null), passwordSchema])
    .nullish()
    .transform((v) => v ?? null),
  phone: z
    .string("Telefone inválido.")
    .refine((v) => [10, 11, 12, 13].includes(v.replace(/\D/g, "").length), "Telefone inválido."),
  dateOfBirth: date,
  medicalNotes: optionalText,
  /** Staff saying the patient accepted the notice. False records nothing. */
  privacyAccepted: z.boolean("Dados inválidos.").optional(),
  cep: z
    .string()
    .nullish()
    .transform((v) => v?.replace(/\D/g, "") || null)
    .refine((v) => !v || v.length === 8, "CEP inválido."),
  logradouro: optionalText,
  numero: optionalText,
  complemento: optionalText,
  bairro: optionalText,
  cidade: optionalText,
  uf: optionalText
    .transform((v) => v?.toUpperCase() ?? null)
    .refine((v) => !v || /^[A-Z]{2}$/.test(v), "UF inválida."),
});

/** Patients need no login. With an email they can also choose a password later. */
export const patientSchema = patientFields.refine(
  (p) => !p.password || p.email,
  "Para ter senha, o paciente precisa de um email."
);

/** Any of the fields; one that is absent stays as it was. */
export const updatePatientSchema = patientFields.omit({ password: true }).partial();

/** Patients are registered on their own screen, which asks for a phone number. */
export const staffRoleSchema = z.enum(["ADMIN", "DENTIST", "RECEPTIONIST"], "Perfil inválido.");

export const createStaffSchema = z.object({
  name: required("Nome"),
  email,
  password: passwordSchema,
  role: staffRoleSchema,
  /** Only an admin chooses; professionals always do. */
  seesPatients: z.boolean("Dados inválidos.").optional(),
});

export const updateUserSchema = z.object({
  name: required("Nome").optional(),
  role: z.enum(["ADMIN", "DENTIST", "RECEPTIONIST", "PATIENT"], "Perfil inválido.").optional(),
  active: z.boolean("Dados inválidos.").optional(),
  seesPatients: z.boolean("Dados inválidos.").optional(),
});

export const updateDentistSchema = z.object({
  specialty: required("Especialidade").optional(),
  room: optionalText.optional(),
  workingHours: z
    .array(
      z
        .object({
          day: z.enum(
            ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"],
            "Dia inválido."
          ),
          start: time,
          end: time,
        })
        .refine((h) => h.start < h.end, "O fim do expediente deve ser depois do início.")
    )
    .optional(),
});

export const serviceSchema = z.object({
  name: required("Nome"),
  durationMinutes: z
    .number("Duração inválida.")
    .int("Duração inválida.")
    .min(5, "Duração mínima: 5 minutos.")
    .max(480, "Duração máxima: 8 horas."),
  priceCents: z
    .number("Preço inválido.")
    .int("Preço inválido.")
    .min(0, "Preço inválido.")
    .nullish()
    .transform((v) => v ?? null),
});

export const timeOffSchema = z
  .object({
    dentistId: z
      .string()
      .nullish()
      .transform((v) => v || null),
    startDate: date,
    endDate: date,
    startTime: time.nullish().transform((v) => v ?? null),
    endTime: time.nullish().transform((v) => v ?? null),
    reason: optionalText,
  })
  .refine((t) => t.startDate <= t.endDate, "O último dia deve ser depois do primeiro.")
  .refine(
    (t) => Boolean(t.startTime) === Boolean(t.endTime),
    "Informe início e fim, ou nenhum dos dois."
  )
  .refine(
    (t) => !t.startTime || !t.endTime || t.startTime < t.endTime,
    "O fim deve ser depois do início."
  );
