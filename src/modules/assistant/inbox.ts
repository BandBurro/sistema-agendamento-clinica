/** What staff see of the assistant's conversations, and who is answering each. */
import { Prisma } from "@/generated/prisma/client";
import { phoneVariants } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { HANDOFF_MS, NEVER } from "./index";

const PER_PAGE = 30;

/** "stopped" is the patient's own choice (PARAR), which staff cannot undo. */
const handler = (pausedUntil: Date | null, now: Date): "assistant" | "staff" | "stopped" =>
  !pausedUntil || pausedUntil <= now
    ? "assistant"
    : pausedUntil.getTime() === NEVER.getTime()
      ? "stopped"
      : "staff";

/** The latest conversations, those waiting for staff first. */
export async function listConversations(page = 1, now = new Date()) {
  const waiting = { pausedUntil: { gt: now, lt: NEVER } };
  const include = { messages: { orderBy: { createdAt: "desc" as const }, take: 1 } };
  const [first, rest] = await Promise.all([
    page === 1
      ? prisma.assistantConversation.findMany({
          where: waiting,
          include,
          orderBy: { lastMessageAt: "desc" },
          take: 100,
        })
      : [],
    prisma.assistantConversation.findMany({
      where: { NOT: waiting },
      include,
      orderBy: [{ lastMessageAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * PER_PAGE,
      take: PER_PAGE + 1,
    }),
  ]);
  const shown = [...first, ...rest.slice(0, PER_PAGE)];
  const names = await patientNames(shown.map((c) => c.phone));
  return {
    more: rest.length > PER_PAGE,
    conversations: shown.map((c) => ({
      id: c.id,
      phone: c.phone,
      patients: names(c.phone),
      handledBy: handler(c.pausedUntil, now),
      lastMessageAt: c.lastMessageAt,
      preview: c.messages[0]?.text.slice(0, 120) ?? "",
    })),
  };
}

async function patientNames(phones: string[]) {
  const variants = phones.flatMap(phoneVariants);
  const rows = variants.length
    ? await prisma.$queryRaw<{ phone: string; name: string }[]>`
        SELECT regexp_replace(p."phone", '\\D', '', 'g') AS "phone", u."name"
        FROM "Patient" p JOIN "User" u ON u."id" = p."userId"
        WHERE regexp_replace(p."phone", '\\D', '', 'g') IN (${Prisma.join(variants)})`
    : [];
  return (phone: string) => {
    const own = phoneVariants(phone);
    return rows.filter((r) => own.includes(r.phone)).map((r) => r.name);
  };
}

/** The last messages of one conversation, oldest first. */
export async function readConversation(id: string, now = new Date()) {
  const conversation = await prisma.assistantConversation.findUnique({
    where: { id },
    include: {
      messages: {
        orderBy: { createdAt: "desc" },
        take: 200,
        select: { id: true, direction: true, text: true, createdAt: true, handledAt: true },
      },
    },
  });
  if (!conversation) return null;
  const { phone, pausedUntil, messages } = conversation;
  const names = await patientNames([phone]);
  return {
    id,
    phone,
    patients: names(phone),
    handledBy: handler(pausedUntil, now),
    messages: messages.reverse(),
  };
}

/** Gives the conversation to staff for a while, or back to the assistant. */
export async function handConversation(
  id: string,
  to: "staff" | "assistant",
  now = new Date()
): Promise<boolean> {
  const { count } = await prisma.assistantConversation.updateMany({
    where: { id, OR: [{ pausedUntil: null }, { pausedUntil: { lt: NEVER } }] },
    data:
      to === "staff"
        ? { pausedUntil: new Date(now.getTime() + HANDOFF_MS) }
        : // Staff may have changed anything meanwhile, so it starts fresh
          { pausedUntil: null, state: Prisma.DbNull },
  });
  return count > 0;
}
