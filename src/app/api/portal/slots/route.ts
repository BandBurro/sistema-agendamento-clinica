import type { NextRequest } from "next/server";
import { addDays, clinicToday } from "@/lib/clinic-time";
import { isDate } from "@/modules/appointments/rules";
import { forPatient } from "@/modules/portal";

/** The next free times: `?dentistId=`, and `?from=` to start later than today. */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const asked = params.get("from");
  const from = isDate(asked) && asked > clinicToday() ? asked : clinicToday();
  return forPatient((_, port) =>
    port.findSlots({
      professionalId: params.get("dentistId") || undefined,
      from,
      to: addDays(from, 30),
      limit: 40,
    })
  );
}
