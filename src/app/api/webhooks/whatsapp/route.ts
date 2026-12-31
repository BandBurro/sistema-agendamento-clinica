import { after, NextRequest, NextResponse } from "next/server";
import { assistantDeps, tellStaff } from "@/connectors/assistant";
import { reportError } from "@/lib/report-error";
import { sameSecret } from "@/lib/secrets";
import { processConversation, receiveMessage } from "@/modules/assistant";
import { answerOffer } from "@/modules/waitlist";
import { parseEvolutionWebhook } from "@/services/evolution-webhook";
import { evolutionInstance } from "@/services/notification";

// The reply is written after the response, within this limit
export const maxDuration = 120;

const SETTLE_MS = 2500;

/**
 * POST /api/webhooks/whatsapp
 *
 * Receives Evolution API's MESSAGES_UPSERT events and answers patients.
 * Requires Authorization: Bearer <ASSISTANT_WEBHOOK_SECRET>.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.ASSISTANT_WEBHOOK_SECRET;
  const deps = assistantDeps();
  if (!secret || !deps) {
    return NextResponse.json({ error: "Assistant is not configured" }, { status: 503 });
  }
  const given = req.headers.get("authorization") ?? "";
  if (!sameSecret(given, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const messages = parseEvolutionWebhook(body, evolutionInstance(), new Date());

  // Stored before answering 200: if this fails, Evolution delivers again
  const conversations = new Set<string>();
  for (const message of messages) {
    const conversationId = await receiveMessage(message);
    if (!conversationId) continue;
    conversations.add(conversationId);
    const patient = await answerOffer(message.phone, conversationId).catch((err) => {
      reportError("waitlist answer", err, { conversationId });
      return null;
    });
    if (patient) tellStaff(`ℹ️ ${patient} respondeu à oferta de horário. Veja em Encaixes.`);
  }

  after(async () => {
    for (const conversationId of conversations) {
      try {
        await processConversation(conversationId, { ...deps, settleMs: SETTLE_MS });
      } catch (err) {
        reportError("assistant", err, { conversationId });
      }
    }
  });

  return NextResponse.json({ ok: true, accepted: conversations.size });
}
