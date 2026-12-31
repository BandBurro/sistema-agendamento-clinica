import { after, NextRequest, NextResponse } from "next/server";
import { assistantDeps } from "@/connectors/assistant";
import { reportError } from "@/lib/report-error";
import { isSigned } from "@/lib/secrets";
import { schedulingEventSchema } from "@/modules/assistant/contract";
import { handleEvent } from "@/modules/external-events";
import { deliverNotifications } from "@/services/notification";

export const maxDuration = 60;

/**
 * POST /api/v1/events, for Package B: the customer's system tells us an
 * appointment changed. Signed with SCHEDULING_EVENTS_SECRET (see lib/secrets.ts).
 */
export async function POST(req: NextRequest) {
  const secret = process.env.SCHEDULING_EVENTS_SECRET;
  if (!secret) return NextResponse.json({ error: "Not available" }, { status: 404 });
  const body = await req.text();
  if (!isSigned(body, req.headers.get("x-signature"), secret)) {
    return NextResponse.json({ error: "Wrong, missing or old signature" }, { status: 401 });
  }
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {}
  const event = schedulingEventSchema.safeParse(json);
  if (!event.success) {
    const problems = event.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    return NextResponse.json({ error: "Invalid event", problems }, { status: 422 });
  }

  // Ask only where the answer can be read and recorded
  const info = await assistantDeps()
    ?.port.describe()
    .catch(() => null);
  const applied = await handleEvent(event.data, {
    askAttendance: Boolean(info?.capabilities.confirmAttendance),
  });
  after(() => deliverNotifications().catch((err) => reportError("notifications", err)));
  return NextResponse.json({ ok: true, applied });
}
