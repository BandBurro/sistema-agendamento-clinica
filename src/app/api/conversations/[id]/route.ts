import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { handConversation, readConversation } from "@/modules/assistant/inbox";

type Context = { params: Promise<{ id: string }> };

export async function GET(_: NextRequest, { params }: Context) {
  const { error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const conversation = await readConversation((await params).id);
  if (!conversation) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(conversation);
}

/** `{ handledBy: "staff" | "assistant" }` decides who answers from now on. */
export async function PATCH(req: NextRequest, { params }: Context) {
  const { session, error } = await requireAuth(["ADMIN", "RECEPTIONIST"]);
  if (error) return error;
  const { id } = await params;
  const { handledBy } = (await req.json().catch(() => null)) ?? {};
  if (handledBy !== "staff" && handledBy !== "assistant") {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }
  if (!(await handConversation(id, handledBy))) {
    return NextResponse.json(
      {
        error:
          "O paciente pediu para não falar com a assistente. Só ele pode voltar, enviando VOLTAR.",
      },
      { status: 409 }
    );
  }
  await audit(prisma, session!.user.id, "update", "conversation", id, { handledBy });
  return NextResponse.json(await readConversation(id));
}
