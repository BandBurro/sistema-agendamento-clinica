import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { listConversations } from "@/modules/assistant/inbox";

export async function GET(req: NextRequest) {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const page = Math.max(1, Math.floor(Number(req.nextUrl.searchParams.get("page"))) || 1);
  return NextResponse.json(await listConversations(page));
}
