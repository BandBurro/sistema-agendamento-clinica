import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { passwordSchema } from "@/lib/validations/auth";

const schema = z.object({ token: z.string().min(1), password: passwordSchema });

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  }

  const now = new Date();
  // One statement, so a link works only once. The new passwordChangedAt ends every open session
  const { count } = await prisma.user.updateMany({
    where: {
      resetTokenHash: createHash("sha256").update(parsed.data.token).digest("hex"),
      resetTokenExp: { gt: now },
      active: true,
    },
    data: {
      password: await bcrypt.hash(parsed.data.password, 12),
      passwordChangedAt: now,
      resetTokenHash: null,
      resetTokenExp: null,
    },
  });
  if (!count) {
    return NextResponse.json(
      { error: "Link inválido ou expirado. Peça um novo." },
      { status: 400 }
    );
  }
  return NextResponse.json({ ok: true });
}
