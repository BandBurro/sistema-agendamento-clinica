/** Opens a new installation: creates its first admin, who then adds everyone else. */
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { createStaffSchema, firstIssue } from "@/lib/validations/clinic";

const LINK_LASTS_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the address where the admin chooses a password, so nobody else ever
 * knows it. Can run again for the same email until that is done, and is refused
 * once the clinic has an admin who can sign in.
 */
export async function createFirstAdmin(
  tx: Prisma.TransactionClient,
  person: { name: string; email: string },
  appUrl: string,
  now = new Date()
): Promise<string> {
  const parsed = createStaffSchema.pick({ name: true, email: true }).safeParse(person);
  if (!parsed.success) throw new Error(firstIssue(parsed.error));
  const { name, email } = parsed.data;

  const admin = await tx.user.findFirst({ where: { role: "ADMIN", password: { not: null } } });
  if (admin) throw new Error("This clinic already has an admin. They add other people in the app.");
  const existing = await tx.user.findUnique({ where: { email } });
  if (existing && existing.role !== "ADMIN") {
    throw new Error("This email already belongs to someone who is not an admin.");
  }

  const token = randomBytes(32).toString("hex");
  const link = {
    resetTokenHash: createHash("sha256").update(token).digest("hex"),
    resetTokenExp: new Date(now.getTime() + LINK_LASTS_MS),
  };
  if (existing) {
    await tx.user.update({ where: { id: existing.id }, data: { name, ...link } });
  } else {
    const { id } = await tx.user.create({
      data: { name, email, role: "ADMIN", emailVerified: true, ...link },
    });
    // Nobody is signed in yet, and the history reads an empty author as the assistant
    await audit(tx, id, "create", "user", id, { role: "ADMIN" });
  }
  return new URL(`/reset-password?token=${token}`, appUrl).href;
}
