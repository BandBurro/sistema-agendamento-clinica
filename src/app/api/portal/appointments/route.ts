import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { forPatient } from "@/modules/portal";

/** Asks for a free time. The clinic approves it. */
export async function POST(req: NextRequest) {
  return forPatient(async (patientId, port) => {
    const { dentistId, date, start, end, notes, requestId } = await req.json();
    return port.book({
      patientId,
      professionalId: dentistId,
      date,
      start,
      end,
      note: notes || undefined,
      idempotencyKey: `portal:${patientId}:${requestId || randomUUID()}`,
    });
  });
}
