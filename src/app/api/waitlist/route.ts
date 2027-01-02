import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { bookingAnswer } from "@/lib/booking-answer";
import { listWaitlist } from "@/modules/waitlist";
import { joinSchema, joinWaitlist } from "@/modules/waitlist-entries";

/** Who waits, each with the soonest free times that suit them. */
export async function GET() {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  return NextResponse.json(await listWaitlist());
}

/** Either `{ appointmentId }`, to bring it forward, or a patient and a specialty. */
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const parsed = joinSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  return bookingAnswer("waitlist POST", () => joinWaitlist(parsed.data, session!.user.id), 201);
}
