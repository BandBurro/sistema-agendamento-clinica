import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { listConversations } from "@/modules/assistant/inbox";
import { ConversationsClient } from "./ConversationsClient";

export default async function ConversationsPage() {
  const session = await auth();
  if (!session?.user || !["ADMIN", "RECEPTIONIST"].includes(session.user.role as string)) {
    redirect("/dashboard");
  }
  return <ConversationsClient initial={await listConversations()} />;
}
