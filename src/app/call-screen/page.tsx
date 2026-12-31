import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { CallScreen } from "./CallScreen";

/** Opened on the television in the waiting room, by someone from reception. */
export default async function CallScreenPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!["ADMIN", "RECEPTIONIST"].includes(session.user.role)) redirect("/dashboard");
  return <CallScreen />;
}
