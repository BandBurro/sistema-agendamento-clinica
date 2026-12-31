import { NextResponse } from "next/server";

/**
 * Refuses a scheduled call without `Authorization: Bearer <CRON_SECRET>`.
 * Returns null when it may run. Without a secret, only development may.
 */
export function refuseCron(req: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV !== "production") return null;
    console.error("[cron] CRON_SECRET is not set, refusing to run");
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }
  if (req.headers.get("authorization") === `Bearer ${secret}`) return null;
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
