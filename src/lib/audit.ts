import type { Prisma } from "@/generated/prisma/client";

export type AuditEntity =
  | "appointment"
  | "patient"
  | "user"
  | "dentist"
  | "service"
  | "timeOff"
  | "conversation"
  | "waitlist";

/**
 * Records who did what, in the same transaction as the change itself. Details
 * hold which fields changed and scheduling facts, never health information.
 */
export const audit = (
  tx: Pick<Prisma.TransactionClient, "auditLog">,
  actorId: string | null,
  action: "create" | "update" | "delete" | "export",
  entity: AuditEntity,
  entityId: string,
  details?: Prisma.InputJsonValue
) => tx.auditLog.create({ data: { actorId, action, entity, entityId, details } });
