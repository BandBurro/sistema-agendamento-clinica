import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { SkeletonList } from "@/components/ui/Loading";
import { DayView } from "./DayView";
import { Suspense } from "react";
import type { Role } from "@/generated/prisma/client";
import type { DentistWithUser } from "@/types";

export default async function DayPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const role = session.user.role as Role;

  let dentists;
  if (role === "DENTIST") {
    dentists = await prisma.dentist.findMany({
      where: { userId: session.user.id },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
  } else {
    dentists = await prisma.dentist.findMany({
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: "asc" } },
    });
  }

  return (
    <Suspense fallback={<SkeletonList rows={6} />}>
      <DayView dentists={dentists as unknown as DentistWithUser[]} role={role} />
    </Suspense>
  );
}
