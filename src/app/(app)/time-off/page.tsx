import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { BOOKABLE } from "@/modules/professionals";
import { TimeOffTab } from "../admin/ClinicSettings";

/** Days off for reception, who cannot open the admin screen, and for professionals to see theirs. */
export default async function TimeOffPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!["ADMIN", "RECEPTIONIST", "DENTIST"].includes(session.user.role)) redirect("/dashboard");
  const canChange = session.user.role !== "DENTIST";
  const dentists = await prisma.dentist.findMany({
    where: BOOKABLE,
    select: { id: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Folgas</h1>
      <TimeOffTab dentists={canChange ? dentists : undefined} />
    </div>
  );
}
