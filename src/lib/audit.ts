import type { Prisma } from "@/generated/prisma/client";

/**
 * Records who did what, in the same transaction as the change itself. Details
 * hold which fields changed and scheduling facts, never health information.
 */
export const audit = (
  tx: Pick<Prisma.TransactionClient, "auditLog">,
  actorId: string | null,
  action: "create" | "update" | "delete",
  entity: "appointment" | "patient" | "user" | "dentist" | "service" | "timeOff",
  entityId: string,
  details?: Prisma.InputJsonValue
) => tx.auditLog.create({ data: { actorId, action, entity, entityId, details } });
