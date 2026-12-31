import { reportError } from "@/lib/report-error";
import { createHash, randomBytes } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { canSendEmail, sendPasswordResetEmail, sendVerificationEmail } from "@/services/email";

const HOUR = 60 * 60 * 1000;

/**
 * Emails a link to choose a new password or, to someone who never confirmed
 * their email, a new confirmation link. The answer never tells whether the
 * account exists.
 */
export async function POST(req: NextRequest) {
  const parsed = z
    .object({ email: z.string().trim().email() })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Email inválido." }, { status: 400 });
  if (!canSendEmail()) {
    return NextResponse.json(
      { error: "Envio de email indisponível. Entre em contato com a clínica." },
      { status: 503 }
    );
  }

  const { email } = parsed.data;
  const limits = [
    await checkRateLimit(`forgot:${clientIp(req)}`, 10, HOUR),
    await checkRateLimit(`forgot:${email.toLowerCase()}`, 3, HOUR),
  ];
  if (limits.some((l) => !l.allowed)) {
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente mais tarde." },
      { status: 429 }
    );
  }

  // After the answer, so that its timing does not reveal the account either
  after(() => sendLink(email).catch((err) => reportError("forgot-password", err)));
  return NextResponse.json({ ok: true });
}

async function sendLink(email: string) {
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    omit: { verifyToken: false },
  });
  if (!user?.email) return;

  const token = randomBytes(32).toString("hex");
  if (user.active) {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        resetTokenHash: createHash("sha256").update(token).digest("hex"),
        resetTokenExp: new Date(Date.now() + HOUR),
      },
    });
    await sendPasswordResetEmail(user.email, user.name, token);
  } else if (user.verifyToken) {
    // Still waiting for confirmation; an account staff deactivated has no token
    await prisma.user.update({
      where: { id: user.id },
      data: { verifyToken: token, verifyTokenExp: new Date(Date.now() + 24 * HOUR) },
    });
    await sendVerificationEmail(user.email, user.name, token);
  }
}
