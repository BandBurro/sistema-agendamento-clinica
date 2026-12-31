/**
 * Conversations: stores what arrives, runs one turn at a time per phone
 * number, and sends the replies.
 */
import { reportError } from "@/lib/report-error";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import type { SchedulingPort } from "./contract";
import {
  failedTurn,
  newConversation,
  runTurn,
  type ConversationState,
  type TurnResult,
} from "./engine";
import type { CallModel } from "./llm";
import { UNREADABLE_MESSAGE } from "./prompts";

export interface AssistantDeps {
  port: SchedulingPort;
  callModel: CallModel;
  /** Sends a WhatsApp text and returns its message id, if known. */
  send: (phone: string, text: string) => Promise<string | null>;
  /** Alerted when a conversation needs a person. */
  staffPhone: string;
  now?: () => Date;
  /** Wait before answering, so several quick messages get one reply. */
  settleMs?: number;
}

export interface Inbound {
  providerMessageId: string;
  phone: string;
  text: string | null;
}

/** One turn must fit in the webhook route's maxDuration, with room to send the reply. */
const TURN_MS = 90_000;
const LOCK_MS = 110_000;
/** After a handoff the assistant stays silent this long. */
export const HANDOFF_MS = 12 * 60 * 60_000;
/** A conversation idle this long starts over. */
const IDLE_MS = 6 * 60 * 60_000;
const MAX_MESSAGES_PER_HOUR = 40;

const STOP_WORDS = new Set(["parar", "pare", "stop"]);
const RESUME_WORDS = new Set(["voltar"]);
export const NEVER = new Date("9999-01-01T00:00:00Z");
const STOP_REPLY =
  "Certo, a assistente virtual não vai mais responder por aqui. Para voltar a falar com ela, envie VOLTAR.";
const LIMIT_REPLY =
  "Recebi muitas mensagens seguidas. Nossa equipe vai continuar o seu atendimento por aqui.";

/** Stores a message. Returns its conversation, or null for a repeated delivery. */
export async function receiveMessage(inbound: Inbound, now = new Date()): Promise<string | null> {
  const conversation = await prisma.assistantConversation.upsert({
    where: { phone: inbound.phone },
    create: { phone: inbound.phone },
    update: {},
  });
  const { count } = await prisma.assistantMessage.createMany({
    data: {
      conversationId: conversation.id,
      direction: "INBOUND",
      providerMessageId: inbound.providerMessageId,
      text: inbound.text ?? UNREADABLE_MESSAGE,
      createdAt: now,
    },
    skipDuplicates: true,
  });
  return count ? conversation.id : null;
}

/** Conversations from the last hours still waiting for a reply nobody is writing. */
export async function unfinishedConversations(now: Date): Promise<string[]> {
  const waiting = await prisma.assistantMessage.findMany({
    where: {
      handledAt: null,
      createdAt: {
        gt: new Date(now.getTime() - HANDOFF_MS),
        lt: new Date(now.getTime() - LOCK_MS),
      },
    },
    distinct: ["conversationId"],
    select: { conversationId: true },
    take: 10,
  });
  return waiting.map((m) => m.conversationId);
}

/** Answers everything waiting in a conversation. Safe to call concurrently. */
export async function processConversation(
  conversationId: string,
  deps: AssistantDeps
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  if (deps.settleMs) await new Promise((resolve) => setTimeout(resolve, deps.settleMs));

  // Checking for more after releasing the lock covers a message that arrived
  // while its own worker was being turned away
  while (await hasWork(conversationId)) {
    const lockedUntil = new Date(now().getTime() + LOCK_MS);
    const { count } = await prisma.assistantConversation.updateMany({
      where: {
        id: conversationId,
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now() } }],
      },
      data: { lockedUntil },
    });
    if (!count) return;

    try {
      await sendWaiting(conversationId, deps);
      await answer(conversationId, deps, now);
      await sendWaiting(conversationId, deps);
    } finally {
      await prisma.assistantConversation.updateMany({
        where: { id: conversationId, lockedUntil },
        data: { lockedUntil: null },
      });
    }
  }
}

const hasWork = async (conversationId: string) =>
  (await prisma.assistantMessage.count({ where: { conversationId, handledAt: null } })) > 0;

async function answer(conversationId: string, deps: AssistantDeps, now: () => Date) {
  const waiting = await prisma.assistantMessage.findMany({
    where: { conversationId, direction: "INBOUND", handledAt: null },
    orderBy: { createdAt: "asc" },
  });
  if (!waiting.length) return;
  const conversation = await prisma.assistantConversation.findUniqueOrThrow({
    where: { id: conversationId },
  });
  const startedAt = now();

  /** Records the outcome in one step: messages answered, reply queued, state kept. */
  const finish = (update: Prisma.AssistantConversationUpdateInput, reply?: string) =>
    prisma.$transaction([
      prisma.assistantMessage.updateMany({
        where: { id: { in: waiting.map((m) => m.id) } },
        data: { handledAt: now() },
      }),
      prisma.assistantConversation.update({
        where: { id: conversationId },
        data: { ...update, lastMessageAt: startedAt },
      }),
      ...(reply
        ? [
            prisma.assistantMessage.create({
              data: { conversationId, direction: "OUTBOUND", text: reply, createdAt: now() },
            }),
          ]
        : []),
    ]);

  const command = waiting[waiting.length - 1].text.trim().toLowerCase();
  if (STOP_WORDS.has(command)) {
    return finish({ pausedUntil: NEVER, state: Prisma.DbNull }, STOP_REPLY);
  }
  const paused = conversation.pausedUntil !== null && conversation.pausedUntil > startedAt;
  if (paused && !RESUME_WORDS.has(command)) return finish({});

  const lastHour = await prisma.assistantMessage.count({
    where: {
      conversationId,
      direction: "INBOUND",
      createdAt: { gt: new Date(startedAt.getTime() - 60 * 60_000) },
    },
  });
  if (lastHour > MAX_MESSAGES_PER_HOUR) {
    await finish({ pausedUntil: new Date(startedAt.getTime() + HANDOFF_MS) }, LIMIT_REPLY);
    return alertStaff(deps, conversation.phone, "Muitas mensagens em pouco tempo.");
  }

  const idle = startedAt.getTime() - conversation.lastMessageAt.getTime() > IDLE_MS;
  const state =
    conversation.state && !idle && !paused
      ? (conversation.state as unknown as ConversationState)
      : newConversation();

  let result: TurnResult;
  try {
    result = await runTurn({
      port: deps.port,
      callModel: deps.callModel,
      state,
      phone: conversation.phone,
      messages: waiting.map((m) => m.text),
      now: startedAt,
      deadline: Date.now() + TURN_MS,
    });
  } catch (err) {
    reportError("assistant turn", err, { conversationId });
    result = failedTurn();
  }

  await finish(
    {
      state: result.state as unknown as Prisma.InputJsonValue,
      pausedUntil: result.handoff ? new Date(startedAt.getTime() + HANDOFF_MS) : null,
    },
    result.reply
  );
  if (result.handoff) await alertStaff(deps, conversation.phone, result.handoff);
  if (result.notice) await tellStaff(deps, `ℹ️ ${result.notice}`);
}

/** Sends queued replies in order. One that fails stays queued for the next run. */
async function sendWaiting(conversationId: string, deps: AssistantDeps) {
  const queued = await prisma.assistantMessage.findMany({
    where: { conversationId, direction: "OUTBOUND", handledAt: null },
    orderBy: { createdAt: "asc" },
    include: { conversation: { select: { phone: true } } },
  });
  for (const message of queued) {
    const providerMessageId = await withRetry(() =>
      deps.send(message.conversation.phone, message.text)
    );
    await prisma.assistantMessage.update({
      where: { id: message.id },
      data: { handledAt: new Date(), providerMessageId },
    });
  }
}

async function withRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return work();
  }
}

const alertStaff = (deps: AssistantDeps, phone: string, reason: string) =>
  tellStaff(deps, `🔔 Atendimento precisa da equipe: +${phone}\n${reason}`);

async function tellStaff(deps: AssistantDeps, text: string) {
  try {
    await deps.send(deps.staffPhone, text);
  } catch (err) {
    reportError("assistant staff alert", err);
  }
}
