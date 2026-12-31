import { reportError } from "@/lib/report-error";
import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { PRIVACY_VERSION } from "@/lib/privacy-notice";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { registerSchema } from "@/lib/validations/auth";
import { canSendEmail, sendVerificationEmail } from "@/services/email";

export async function POST(req: NextRequest) {
  try {
    // Rate-limit registrations per IP (5 per 15 minutes)
    const rl = await checkRateLimit(`register:${clientIp(req)}`, 5, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: `Muitas tentativas de cadastro. Tente novamente em ${rl.retryAfterSeconds} segundos.`,
        },
        { status: 429 },
      );
    }

    if (!canSendEmail()) {
      return NextResponse.json(
        { error: "Cadastro online indisponível. Entre em contato com a clínica." },
        { status: 503 },
      );
    }

    // Validate with Zod (confirmPassword is stripped before DB write)
    const body = await req.json();
    const parsed = registerSchema.safeParse(body);

    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      // Return the first validation message found
      const first = Object.values(fields).flat()[0];
      return NextResponse.json(
        { error: first ?? "Dados inválidos.", fields },
        { status: 400 },
      );
    }

    const {
      name,
      email,
      password,
      phone,
      dateOfBirth,
      cep,
      logradouro,
      numero,
      complemento,
      bairro,
      cidade,
      uf,
    } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return NextResponse.json(
        { error: "Este email já está em uso." },
        { status: 409 },
      );
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    // Generate a 64-char hex verification token, expires in 24 hours
    const verifyToken = randomBytes(32).toString("hex");
    const verifyTokenExp = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const cepDigits = cep ? cep.replace(/\D/g, "") : "";
    const blankToNull = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

    const user = await prisma.user.create({
      data: {
        name,
        email,
        password: hashedPassword,
        role: "PATIENT",
        active: false,        // activated after email verification
        emailVerified: false,
        verifyToken,
        verifyTokenExp,
        patient: {
          create: {
            phone,
            dateOfBirth: new Date(dateOfBirth),
            privacyAcceptedAt: new Date(),
            privacyVersion: PRIVACY_VERSION,
            cep: cepDigits.length === 8 ? cepDigits : null,
            logradouro: blankToNull(logradouro),
            numero: blankToNull(numero),
            complemento: blankToNull(complemento),
            bairro: blankToNull(bairro),
            cidade: blankToNull(cidade),
            uf: uf && uf.trim() ? uf.trim().toUpperCase() : null,
          },
        },
      },
    });

    let devLink: string | undefined;
    try {
      ({ devLink } = await sendVerificationEmail(email, name, verifyToken));
    } catch (err) {
      // Without the email the account could never be used, so let them try again
      reportError("register email", err);
      await prisma.$transaction([
        prisma.patient.delete({ where: { userId: user.id } }),
        prisma.user.delete({ where: { id: user.id } }),
      ]);
      return NextResponse.json(
        { error: "Não foi possível enviar o email de confirmação. Tente novamente." },
        { status: 502 },
      );
    }

    return NextResponse.json(
      {
        message: "Conta criada. Verifique seu email para ativar o acesso.",
        ...(devLink ? { devVerifyLink: devLink } : {}),
      },
      { status: 201 },
    );
  } catch (err) {
    reportError("register", err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
