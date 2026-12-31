import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { WaitlistClient } from "./WaitlistClient";

export default async function WaitlistPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!["ADMIN", "RECEPTIONIST"].includes(session.user.role)) redirect("/dashboard");
  const dentists = await prisma.dentist.findMany({
    where: { user: { active: true } },
    select: { id: true, specialty: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return (
    <WaitlistClient
      professionals={dentists.map((d) => ({
        id: d.id,
        specialty: d.specialty,
        name: d.user.name,
      }))}
    />
  );
}
