/** What every patient portal route needs: who is asking, and the calendar. */
import { NextResponse } from "next/server";
import { internalScheduling } from "@/connectors";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { SchedulingError, type SchedulingErrorCode } from "@/modules/assistant/contract";

const ANSWERS: Record<SchedulingErrorCode, [status: number, message: string]> = {
  INVALID: [409, "Você já tem outra consulta nesse horário, ou os dados são inválidos."],
  CONFLICT: [409, "Esse horário acabou de ser ocupado. Escolha outro."],
  FORBIDDEN: [403, "Não é possível fazer isso por aqui. Fale com a recepção."],
  NOT_FOUND: [404, "Agendamento não encontrado."],
  UNSUPPORTED: [403, "Não é possível fazer isso por aqui. Fale com a recepção."],
  UNAVAILABLE: [500, "Erro interno do servidor."],
};

/** Runs a request for the signed-in patient. New times wait for the clinic's approval. */
export async function forPatient<T>(
  work: (patientId: string, port: ReturnType<typeof internalScheduling>) => Promise<T>
): Promise<NextResponse> {
  const { session, error } = await requireAuth(["PATIENT"]);
  if (error) return error;
  const patient = await prisma.patient.findUnique({ where: { userId: session!.user.id } });
  if (!patient) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const port = internalScheduling({
      booking: "pending",
      channel: { name: "Portal", actorId: session!.user.id },
    });
    return NextResponse.json(await work(patient.id, port));
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    }
    if (!(err instanceof SchedulingError)) throw err;
    const [status, message] = ANSWERS[err.code];
    return NextResponse.json({ error: message }, { status });
  }
}
