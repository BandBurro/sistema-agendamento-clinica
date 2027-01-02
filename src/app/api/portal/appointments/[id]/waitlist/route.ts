import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { bookingAnswer } from "@/lib/booking-answer";
import { prisma } from "@/lib/prisma";
import { joinWaitlist, leaveWaitlist } from "@/modules/waitlist-entries";

type Context = { params: Promise<{ id: string }> };

async function signedInPatient() {
  const { session, error } = await requireAuth(["PATIENT"]);
  if (error) return { error };
  const userId = session!.user.id;
  const patient = await prisma.patient.findUnique({ where: { userId } });
  if (!patient) return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  return { patientId: patient.id, userId };
}

/** The patient wants an earlier time than this appointment of theirs. */
export async function POST(_: NextRequest, { params }: Context) {
  const { error, patientId, userId } = await signedInPatient();
  if (error) return error;
  const { id } = await params;
  return bookingAnswer("portal waitlist", () =>
    joinWaitlist({ appointmentId: id }, userId, { ownerId: patientId })
  );
}

export async function DELETE(_: NextRequest, { params }: Context) {
  const { error, patientId, userId } = await signedInPatient();
  if (error) return error;
  const { id } = await params;
  await leaveWaitlist({ appointmentId: id, patientId }, userId);
  return NextResponse.json({ ok: true });
}
