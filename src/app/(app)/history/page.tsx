import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { ENTITY_LABELS } from "@/modules/history";
import { HistoryClient } from "./HistoryClient";

export default async function HistoryPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (session.user.role !== "ADMIN") redirect("/dashboard");
  return <HistoryClient entities={ENTITY_LABELS} />;
}
