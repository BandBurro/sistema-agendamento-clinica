/** Reads Evolution API's `messages.upsert` webhook (v2). */
import { z } from "zod";

export interface InboundMessage {
  providerMessageId: string;
  /** Digits with country code. */
  phone: string;
  /** Null for audio, images without caption, files and the like. */
  text: string | null;
}

const messageSchema = z.object({
  key: z.object({
    id: z.string().min(1),
    remoteJid: z.string(),
    remoteJidAlt: z.string().nullish(),
    fromMe: z.boolean().nullish(),
  }),
  messageType: z.string().nullish(),
  messageTimestamp: z.coerce.number().nullish(),
  message: z.record(z.string(), z.unknown()).nullish(),
});

const payloadSchema = z.object({
  event: z.string(),
  instance: z.string(),
  data: z.unknown(),
});

// Not something a person said: nothing to answer
const IGNORED_TYPES = new Set([
  "reactionMessage",
  "protocolMessage",
  "senderKeyDistributionMessage",
  "pollUpdateMessage",
  "editedMessage",
]);

const MAX_TEXT = 2000;
const MAX_AGE_SECONDS = 30 * 60;

function textOf(message: Record<string, unknown>): string | null {
  const caption = (key: string) => (message[key] as { caption?: unknown } | undefined)?.caption;
  const text = [
    message.conversation,
    (message.extendedTextMessage as { text?: unknown } | undefined)?.text,
    caption("imageMessage"),
    caption("videoMessage"),
    caption("documentMessage"),
  ].find((t): t is string => typeof t === "string" && t.trim() !== "");
  return text ? text.trim().slice(0, MAX_TEXT) : null;
}

/** Direct messages from people. Groups, status posts, our own and stale messages are dropped. */
export function parseEvolutionWebhook(
  body: unknown,
  instance: string,
  now: Date
): InboundMessage[] {
  const payload = payloadSchema.safeParse(body);
  if (!payload.success || payload.data.instance !== instance) return [];
  if (payload.data.event.toLowerCase().replace(/_/g, ".") !== "messages.upsert") return [];

  const { data } = payload.data;
  return (Array.isArray(data) ? data : [data]).flatMap((item): InboundMessage[] => {
    const parsed = messageSchema.safeParse(item);
    if (!parsed.success) return [];
    const { key, message, messageType, messageTimestamp } = parsed.data;
    if (key.fromMe || !message || (messageType && IGNORED_TYPES.has(messageType))) return [];
    // After a reconnect WhatsApp replays old messages; answering those would confuse people
    if (messageTimestamp && now.getTime() / 1000 - messageTimestamp > MAX_AGE_SECONDS) return [];

    // "@lid" ids hide the phone number; the alternative id carries it
    const jid = [key.remoteJid, key.remoteJidAlt].find((j) => j?.endsWith("@s.whatsapp.net"));
    const phone = jid?.split("@")[0].split(":")[0] ?? "";
    if (!/^[1-9]\d{7,14}$/.test(phone)) return [];

    return [
      {
        providerMessageId: key.id,
        phone,
        text: textOf(message),
      },
    ];
  });
}
