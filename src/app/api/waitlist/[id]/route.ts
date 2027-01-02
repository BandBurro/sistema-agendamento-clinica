import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { leaveWaitlist } from "@/modules/waitlist-entries";

export async function DELETE(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const { id } = await params;
  if (await leaveWaitlist({ id }, session!.user.id)) return NextResponse.json({ ok: true });
  return NextResponse.json({ error: "Esse pedido não está mais na lista." }, { status: 404 });
}
