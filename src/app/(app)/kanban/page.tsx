import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { KanbanBoard } from "@/components/kanban/KanbanBoard";
import { HAS_CALENDAR, ownFirst } from "@/modules/professionals";
import type { DentistWithUser } from "@/types";

export default async function KanbanPage() {
  const session = await auth();
  if (!session?.user || !["ADMIN", "RECEPTIONIST"].includes(session.user.role as string)) {
    redirect("/dashboard");
  }

  const dentists = ownFirst(
    await prisma.dentist.findMany({
      where: HAS_CALENDAR,
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    session.user.id
  );

  return (
    <KanbanBoard dentists={dentists as unknown as DentistWithUser[]} />
  );
}
