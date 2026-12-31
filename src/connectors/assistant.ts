/** Wires the WhatsApp assistant to this installation. */
import { reportError } from "@/lib/report-error";
import { after } from "next/server";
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
      reportError("assistant", err, { conversationId: id })
    );
  }
  return ids.length;
}

/** Tells the clinic's staff phone something, after the current request is answered. */
export function tellStaff(text: string) {
  const phone = process.env.ASSISTANT_STAFF_PHONE;
  if (!phone || !isWhatsAppConfigured()) return;
  after(() => sendWhatsApp(phone, text).catch((err) => reportError("staff note", err)));
}
