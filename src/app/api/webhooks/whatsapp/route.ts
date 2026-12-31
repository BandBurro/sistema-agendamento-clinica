import { createHash, timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { schedulingPort } from "@/connectors";
import { processConversation, receiveMessage } from "@/modules/assistant";
import { callModel, isModelConfigured } from "@/modules/assistant/llm";
import { parseEvolutionWebhook } from "@/services/evolution-webhook";
import { sendWhatsApp } from "@/services/notification";

// The reply is written after the response, within this limit
export const maxDuration = 120;

/** The Evolution instance `sendWhatsApp` sends from. */
const INSTANCE = "clinica";
const SETTLE_MS = 2500;

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * POST /api/webhooks/whatsapp
 *
 * Receives Evolution API's MESSAGES_UPSERT events and answers patients.
 * Requires Authorization: Bearer <ASSISTANT_WEBHOOK_SECRET>.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.ASSISTANT_WEBHOOK_SECRET;
  // Patients are told the team was alerted, so there must be someone to alert
  const staffPhone = process.env.ASSISTANT_STAFF_PHONE;
  const configured =
    secret &&
    staffPhone &&
    isModelConfigured() &&
    process.env.EVOLUTION_API_URL &&
    process.env.EVOLUTION_API_KEY;
  if (!configured) {
    return NextResponse.json({ error: "Assistant is not configured" }, { status: 503 });
  }
  const given = req.headers.get("authorization") ?? "";
  if (!timingSafeEqual(sha256(given), sha256(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const messages = parseEvolutionWebhook(body, INSTANCE, new Date());

  // Stored before answering 200: if this fails, Evolution delivers again
  const conversations = new Set<string>();
  for (const message of messages) {
    const conversationId = await receiveMessage(message);
    if (conversationId) conversations.add(conversationId);
  }

  after(async () => {
    for (const conversationId of conversations) {
      try {
        await processConversation(conversationId, {
          port: schedulingPort(),
          callModel,
          send: sendWhatsApp,
          staffPhone,
          settleMs: SETTLE_MS,
        });
      } catch (err) {
        console.error("[assistant] conversation failed", { conversationId }, err);
      }
    }
  });

  return NextResponse.json({ ok: true, accepted: conversations.size });
}
