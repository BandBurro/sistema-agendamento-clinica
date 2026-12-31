import type { NextRequest } from "next/server";
import { addDays, clinicToday } from "@/lib/clinic-time";
import { sameSpecialty } from "@/lib/specialties";
import { isDate } from "@/modules/appointments/rules";
import { findSlotsAmong } from "@/modules/assistant/slots";
import { forPatient } from "@/modules/portal";

/** The next free times of `?dentistId=`, or of everyone in `?specialty=`. `?from=` starts later than today. */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const asked = params.get("from");
  const from = isDate(asked) && asked > clinicToday() ? asked : clinicToday();
  const query = { from, to: addDays(from, 30), limit: 40 };
  const dentistId = params.get("dentistId");
  const specialty = params.get("specialty");
  return forPatient(async (_, port) => {
    if (dentistId || !specialty) {
      return port.findSlots({ ...query, professionalId: dentistId || undefined });
    }
    const professionals = await port.listProfessionals();
    return findSlotsAmong(
      port,
      professionals.filter((p) => p.specialty && sameSpecialty(p.specialty, specialty)),
      query
    );
  });
}
