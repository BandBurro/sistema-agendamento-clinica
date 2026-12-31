import { NextResponse } from "next/server";
import { BookingError } from "@/modules/appointments/booking";
import { reportError } from "./report-error";

/** Answers with what the work returns, or with the reason a booking was refused. */
export async function bookingAnswer(where: string, work: () => Promise<unknown>, status = 200) {
  try {
    return NextResponse.json((await work()) ?? { ok: true }, { status });
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    reportError(where, err);
    return NextResponse.json({ error: "Erro interno do servidor." }, { status: 500 });
  }
}
