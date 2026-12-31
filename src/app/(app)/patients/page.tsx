import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { listPatients } from "@/modules/patients/list";
import { PatientsClient } from "./PatientsClient";

export default async function PatientsPage() {
  const session = await auth();
  if (!session?.user || !["ADMIN", "RECEPTIONIST", "DENTIST"].includes(session.user.role as string)) {
    redirect("/dashboard");
  }

  const { patients, total } = await listPatients();

  return <PatientsClient initial={{ patients, total }} />;
}
