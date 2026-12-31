import { prisma } from "@/lib/prisma";

/**
 * Counts a call against a fixed window. Kept in the database, because each
 * server instance has its own memory.
 * @param key Unique key per subject (e.g. "register:1.2.3.4")
 */
export async function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds?: number }> {
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);
  const [entry] = await prisma.$queryRaw<{ count: number; resetAt: Date }[]>`
    INSERT INTO "RateLimit" ("key", "count", "resetAt") VALUES (${key}, 1, ${resetAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN 1 ELSE "RateLimit"."count" + 1 END,
      "resetAt" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN ${resetAt} ELSE "RateLimit"."resetAt" END
    RETURNING "count", "resetAt"`;

  if (entry.count <= limit) return { allowed: true };
  return {
    allowed: false,
    retryAfterSeconds: Math.ceil((entry.resetAt.getTime() - now.getTime()) / 1000),
  };
}

export const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
  req.headers.get("x-real-ip") ??
  "unknown";
