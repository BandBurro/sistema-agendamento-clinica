import { after, NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { bookingAnswer } from "@/lib/booking-answer";
import { reportError } from "@/lib/report-error";
import { offerSlot, slotSchema } from "@/modules/waitlist";
import { deliverNotifications, isWhatsAppConfigured } from "@/services/notification";

/** Tells the patient about a free time over WhatsApp. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const { id } = await params;
  const parsed = slotSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  if (!isWhatsAppConfigured()) {
    return NextResponse.json(
      { error: "O WhatsApp não está configurado. Ligue para o paciente." },
      { status: 409 }
    );
  }
  const answer = await bookingAnswer("waitlist offer", () =>
    offerSlot(id, parsed.data, session!.user.id)
  );
  if (answer.ok) after(() => deliverNotifications().catch((e) => reportError("notifications", e)));
  return answer;
}
