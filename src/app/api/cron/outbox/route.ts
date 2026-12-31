import { NextRequest, NextResponse } from "next/server";
import { resumeConversations } from "@/connectors/assistant";
import { refuseCron } from "@/lib/cron-auth";
import { deliverNotifications } from "@/services/notification";

export const maxDuration = 60;

/**
 * GET /api/cron/outbox
 *
 * Retries messages that could not be sent. Failed messages are also retried
 * when any appointment changes and by the daily reminders, so scheduling this
 * is optional; every 5 minutes is ideal where the hosting plan allows it.
 */
export async function GET(req: NextRequest) {
  const refused = refuseCron(req);
  if (refused) return refused;

  const report = await deliverNotifications();
  const conversations = await resumeConversations();
  return NextResponse.json({ ok: true, ...report, conversations });
}
