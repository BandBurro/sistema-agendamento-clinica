import type { NextRequest } from "next/server";
import { tellStaff } from "@/connectors/assistant";
import { forPatient } from "@/modules/portal";
import { describeSlot } from "@/modules/assistant/tools";

type Context = { params: Promise<{ id: string }> };

/** Moves the patient's own appointment to a free time. */
export async function PATCH(req: NextRequest, { params }: Context) {
  const { id } = await params;
  return forPatient(async (patientId, port) => {
    const { dentistId, date, start, end } = await req.json();
    const moved = await port.reschedule({
      appointmentId: id,
      patientId,
      professionalId: dentistId,
      date,
      start,
      end,
      idempotencyKey: `portal:reschedule:${id}`,
    });
    tellStaff(
      `ℹ️ Pedido de remarcação pelo portal, aguardando aprovação: ${describeSlot(moved, moved.professional.name)}.`
    );
    return moved;
  });
}

/** Cancels the patient's own appointment. */
export async function DELETE(_: NextRequest, { params }: Context) {
  const { id } = await params;
  return forPatient(async (patientId, port) => {
    const cancelled = await port.cancel({
      appointmentId: id,
      patientId,
      idempotencyKey: `portal:cancel:${id}`,
    });
    tellStaff(
      `ℹ️ Consulta cancelada pelo portal: ${describeSlot(cancelled, cancelled.professional.name)}.`
    );
    return cancelled;
  });
}
