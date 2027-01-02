/** The audit log in words: who changed what, and when. */
import type { AppointmentStatus, AuditLog, Role } from "@/generated/prisma/client";
import type { AuditEntity } from "@/lib/audit";
import { clinicNow, dateFromDb } from "@/lib/clinic-time";
import { prisma } from "@/lib/prisma";
import { STATUS_LABELS } from "@/types";

const PER_PAGE = 50;

export const ENTITY_LABELS: Record<AuditEntity, string> = {
  appointment: "Agendamento",
  patient: "Paciente",
  user: "Usuário",
  dentist: "Profissional",
  service: "Serviço",
  timeOff: "Folga",
  conversation: "Conversa",
  waitlist: "Encaixe",
};
export const isAuditEntity = (value: string | null): value is AuditEntity =>
  value !== null && Object.hasOwn(ENTITY_LABELS, value);

const ACTIONS: Record<string, string> = {
  create: "Criou",
  update: "Alterou",
  delete: "Removeu",
  export: "Exportou os dados",
};
const ROLES: Record<Role, string> = {
  ADMIN: "administração",
  DENTIST: "profissional",
  RECEPTIONIST: "recepção",
  PATIENT: "paciente",
};
const FIELDS: Record<string, string> = {
  name: "nome",
  email: "email",
  phone: "telefone",
  dateOfBirth: "data de nascimento",
  medicalNotes: "observações de saúde",
  cep: "CEP",
  logradouro: "endereço",
  numero: "número",
  complemento: "complemento",
  bairro: "bairro",
  cidade: "cidade",
  uf: "UF",
  specialty: "especialidade",
  room: "sala",
  workingHours: "horário de atendimento",
  durationMinutes: "duração",
  priceCents: "preço",
};
const VISITS: Record<string, string> = {
  arrive: "chegada registrada",
  undo: "chegada desfeita",
  call: "paciente chamado",
};
const VIA: Record<string, string> = {
  whatsapp: "pelo WhatsApp",
  portal: "pelo portal",
  waitlist: "pela lista de encaixes",
};

/** "2026-05-04 09:00" as "04/05/2026 09:00". */
const when = (value: unknown) =>
  String(value).replace(/^(\d{4})-(\d\d)-(\d\d)/, (_, y, m, d) => `${d}/${m}/${y}`);
const status = (value: unknown) => STATUS_LABELS[value as AppointmentStatus] ?? String(value);
const role = (value: unknown) => ROLES[value as Role] ?? String(value);

/** What a log's details say. Parts it does not know are left out. */
export function describeDetails(entity: string, details: unknown): string {
  if (!details || typeof details !== "object") return "";
  const d = details as Record<string, unknown>;
  const parts: (string | false | undefined)[] = [
    Array.isArray(d.status) && `${status(d.status[0])} → ${status(d.status[1])}`,
    d.from && d.to ? `de ${when(d.from)} para ${when(d.to)}` : d.to ? when(d.to) : undefined,
    typeof d.date === "string" && when(d.date),
    typeof d.visit === "string" && VISITS[d.visit],
    d.attendance === true && "presença confirmada",
    d.notes === "changed" && "observações",
    typeof d.offered === "string" && `ofereceu ${when(d.offered)}`,
    d.privacy === "accepted" && "aviso de privacidade aceito",
    d.anonymized === true && "dados pessoais apagados",
    Array.isArray(d.role)
      ? `perfil: ${role(d.role[0])} → ${role(d.role[1])}`
      : typeof d.role === "string" && `perfil: ${role(d.role)}`,
    typeof d.active === "boolean" && (d.active ? "ativou o acesso" : "desativou o acesso"),
    typeof d.seesPatients === "boolean" &&
      (d.seesPatients ? "passou a atender pacientes" : "deixou de atender pacientes"),
    d.handledBy === "staff" && "equipe assumiu",
    d.handledBy === "assistant" && "devolveu para a assistente",
    typeof d.startDate === "string" &&
      (d.startDate === d.endDate ? when(d.startDate) : `${when(d.startDate)} a ${when(d.endDate)}`),
    entity === "user" && d.name === "changed" && "nome",
  ];
  const fields = Array.isArray(d.fields)
    ? d.fields
    : ["dentist", "service"].includes(entity)
      ? Object.keys(d)
      : [];
  const named = fields.map((f) => FIELDS[String(f)]).filter(Boolean);
  if (named.length) parts.push(named.join(", "));
  if (typeof d.via === "string") parts.push(VIA[d.via]);
  return parts.filter(Boolean).join(" · ");
}

/** Who a log was about, for records that may be gone by now. */
const personIn = ({ details }: AuditLog, key: "patientId" | "dentistId") => {
  const id = (details as Record<string, unknown> | null)?.[key];
  return typeof id === "string" ? id : null;
};

/** What each log is about, by its current name. */
async function subjectsOf(logs: AuditLog[]) {
  const ids = (entity: AuditEntity) => ({
    in: [...new Set(logs.filter((l) => l.entity === entity).map((l) => l.entityId))],
  });
  const name = { user: { select: { name: true } } };
  const [appointments, patients, users, dentists, services, daysOff, waiting] = await Promise.all([
    prisma.appointment.findMany({
      where: { id: ids("appointment") },
      select: { id: true, date: true, patient: { select: name } },
    }),
    prisma.patient.findMany({
      where: {
        id: { in: [...ids("patient").in, ...logs.flatMap((l) => personIn(l, "patientId") ?? [])] },
      },
      select: { id: true, ...name },
    }),
    prisma.user.findMany({ where: { id: ids("user") }, select: { id: true, name: true } }),
    prisma.dentist.findMany({
      where: {
        id: { in: [...ids("dentist").in, ...logs.flatMap((l) => personIn(l, "dentistId") ?? [])] },
      },
      select: { id: true, ...name },
    }),
    prisma.service.findMany({ where: { id: ids("service") }, select: { id: true, name: true } }),
    prisma.timeOff.findMany({
      where: { id: ids("timeOff") },
      select: { id: true, dentist: { select: name } },
    }),
    prisma.waitlistEntry.findMany({
      where: { id: ids("waitlist") },
      select: { id: true, patient: { select: name } },
    }),
  ]);
  return new Map<string, string>([
    ...appointments.map(
      (a) => [a.id, `${a.patient.user.name}, ${when(dateFromDb(a.date))}`] as const
    ),
    ...[...patients, ...dentists].map((p) => [p.id, p.user.name] as const),
    ...[...users, ...services].map((u) => [u.id, u.name] as const),
    ...daysOff.map((t) => [t.id, t.dentist?.user.name ?? "Clínica inteira"] as const),
    ...waiting.map((w) => [w.id, w.patient.user.name] as const),
  ]);
}

/** The latest changes first, one page at a time. */
export async function listHistory(page = 1, entity?: AuditEntity) {
  const logs = await prisma.auditLog.findMany({
    where: { entity },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PER_PAGE,
    take: PER_PAGE + 1,
  });
  const shown = logs.slice(0, PER_PAGE);
  const [subjects, actors] = await Promise.all([
    subjectsOf(shown),
    prisma.user.findMany({
      where: { id: { in: shown.flatMap((l) => l.actorId ?? []) } },
      select: { id: true, name: true },
    }),
  ]);
  const actorNames = new Map(actors.map((a) => [a.id, a.name]));
  return {
    more: logs.length > PER_PAGE,
    entries: shown.map((log) => {
      const { date, time } = clinicNow(log.createdAt);
      return {
        id: log.id,
        date,
        time,
        actor: log.actorId
          ? (actorNames.get(log.actorId) ?? "Usuário removido")
          : "Assistente do WhatsApp",
        action: ACTIONS[log.action] ?? log.action,
        entity: ENTITY_LABELS[log.entity as AuditEntity] ?? log.entity,
        subject:
          subjects.get(log.entityId) ??
          subjects.get(personIn(log, "patientId") ?? personIn(log, "dentistId") ?? "") ??
          null,
        details: describeDetails(log.entity, log.details),
      };
    }),
  };
}
export type History = Awaited<ReturnType<typeof listHistory>>;
