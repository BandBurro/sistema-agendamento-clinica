import { NextRequest, NextResponse } from "next/server";
import { assistantDeps, resumeConversations } from "@/connectors/assistant";
import { refuseCron } from "@/lib/cron-auth";
import { deliverNotifications, queueReminders } from "@/services/notification";

export const maxDuration = 60;

/**
 * GET /api/cron/reminders
 *
 * Reminds patients of tomorrow's appointments, and retries anything waiting.
 * Vercel Cron calls it daily (see vercel.json) with the CRON_SECRET.
 */
export async function GET(req: NextRequest) {
  const refused = refuseCron(req);
  if (refused) return refused;

  const reminders = await queueReminders(new Date(), {
    askAttendance: assistantDeps() !== null,
  });
  const report = await deliverNotifications();
  await resumeConversations();
  console.log("[cron/reminders]", reminders, report);
  return NextResponse.json({ ok: true, ...reminders, ...report });
}
