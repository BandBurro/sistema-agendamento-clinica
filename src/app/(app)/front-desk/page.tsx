import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { FrontDeskClient } from "./FrontDeskClient";

export default async function FrontDeskPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (session.user.role === "PATIENT") redirect("/portal");
  return <FrontDeskClient role={session.user.role} userId={session.user.id} />;
}
