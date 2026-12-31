"use client";

import { useEffect, useState } from "react";
import { clinicNow } from "@/lib/clinic-time";

/** The clinic's wall clock as a Date to read with local getters, like lib/time.ts. */
const read = () => {
  const { date, time } = clinicNow(new Date());
  return new Date(`${date}T${time}`);
};

/** The clinic's current time, whatever the timezone of this computer. Updates by itself. */
export function useClinicNow(): Date {
  const [now, setNow] = useState(read);
  useEffect(() => {
    const id = setInterval(() => setNow(read()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
