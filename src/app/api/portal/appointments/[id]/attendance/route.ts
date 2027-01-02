import { forPatient } from "@/modules/portal";

/** The patient says they will come, as they can by answering the WhatsApp reminder. */
export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return forPatient((patientId, port) =>
    port.confirmAttendance({
      appointmentId: id,
      patientId,
      idempotencyKey: `portal:attendance:${id}`,
    })
  );
}
