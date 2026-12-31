/** Wires the WhatsApp assistant to this installation. */
import {
  processConversation,
  unfinishedConversations,
  type AssistantDeps,
} from "@/modules/assistant";
import { callModel, isModelConfigured } from "@/modules/assistant/llm";
import { isWhatsAppConfigured, sendWhatsApp } from "@/services/notification";
import { schedulingPort } from "./index";

/** Null until everything it needs is set. */
export function assistantDeps(): AssistantDeps | null {
  // Patients are told the team was alerted, so there must be someone to alert
  const staffPhone = process.env.ASSISTANT_STAFF_PHONE;
  if (!staffPhone || !isModelConfigured() || !isWhatsAppConfigured()) return null;
  return { port: schedulingPort(), callModel, send: sendWhatsApp, staffPhone };
}

/** Finishes conversations a crash or a WhatsApp outage left without a reply. */
export async function resumeConversations(now = new Date()): Promise<number> {
  const deps = assistantDeps();
  if (!deps) return 0;
  const ids = await unfinishedConversations(now);
  for (const id of ids) {
    await processConversation(id, deps).catch((err) =>
      console.error("[assistant] conversation failed", { conversationId: id }, err)
    );
  }
  return ids.length;
}
