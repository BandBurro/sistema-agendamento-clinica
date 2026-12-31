import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { firstIssue, serviceSchema } from "@/lib/validations/clinic";

export async function GET() {
  const { error } = await requireAuth();
  if (error) return error;
  return NextResponse.json(
    await prisma.service.findMany({ where: { active: true }, orderBy: { name: "asc" } })
  );
}

/** Adds a service, or changes the one with the same name (also bringing it back). */
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN"]);
  if (error) return error;

  const parsed = serviceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { name, ...rest } = parsed.data;
  const service = await prisma.$transaction(async (tx) => {
    const saved = await tx.service.upsert({
      where: { name },
      create: { name, ...rest },
      update: { ...rest, active: true },
    });
    await audit(tx, session!.user.id, "update", "service", saved.id, parsed.data);
    return saved;
  });
  return NextResponse.json(service, { status: 201 });
}
