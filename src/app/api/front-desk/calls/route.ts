import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { latestCalls } from "@/modules/appointments/visit";

/** For the screen in the waiting room. */
export async function GET() {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  return NextResponse.json(await latestCalls());
}
