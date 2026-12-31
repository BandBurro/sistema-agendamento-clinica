/**
 * Sends email through whatever SMTP server SMTP_URL names. Without one,
 * development logs the message instead and production refuses.
 */
import nodemailer from "nodemailer";

const isDev = process.env.NODE_ENV !== "production";

/** Whether an email would reach someone (or, in development, the log). */
export const canSendEmail = () => isDev || Boolean(process.env.SMTP_URL && process.env.EMAIL_FROM);

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function send(
  to: string,
  name: string,
  subject: string,
  intro: string,
  link: string,
  expires: string
) {
  const text = `Olá, ${name}!\n\n${intro}\n\n${link}\n\nEste link expira em ${expires}. Se você não fez este pedido, ignore este email.`;
  const { SMTP_URL, EMAIL_FROM } = process.env;
  if (!SMTP_URL || !EMAIL_FROM) {
    if (!isDev) throw new Error("SMTP_URL and EMAIL_FROM are not configured");
    console.log(`[email] To: ${to}\n${subject}\n\n${text}`);
    return;
  }
  const html = `<p>Olá, ${escapeHtml(name)}!</p><p>${intro}</p><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>Este link expira em ${expires}. Se você não fez este pedido, ignore este email.</p>`;
  await nodemailer
    .createTransport(SMTP_URL)
    .sendMail({ from: EMAIL_FROM, to, subject, text, html });
}

const url = (path: string, token: string) =>
  `${process.env.NEXTAUTH_URL ?? "http://localhost:3000"}${path}?token=${token}`;

/** Returns the link in development only, so sign-up can be tried without an inbox. */
export async function sendVerificationEmail(
  email: string,
  name: string,
  token: string
): Promise<{ devLink?: string }> {
  const link = url("/verify-email", token);
  await send(
    email,
    name,
    "Confirme seu email",
    "Clique no link abaixo para ativar sua conta:",
    link,
    "24 horas"
  );
  return isDev ? { devLink: link } : {};
}

export async function sendPasswordResetEmail(email: string, name: string, token: string) {
  const link = url("/reset-password", token);
  await send(
    email,
    name,
    "Redefinir senha",
    "Clique no link abaixo para escolher uma nova senha:",
    link,
    "1 hora"
  );
}
