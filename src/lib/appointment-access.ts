import type { Role } from "@/generated/prisma/client";

interface AppointmentParties {
  patient: { user: { id: string } };
  dentist: { user: { id: string } };
}

/**
 * Whether this user may reach this appointment at all. Admins and receptionists
 * reach every appointment; dentists and patients reach only their own. What each role may
 * change is decided by the route.
 */
export function canAccessAppointment(
  user: { id: string; role: Role },
  appointment: AppointmentParties
): boolean {
  switch (user.role) {
    case "ADMIN":
    case "RECEPTIONIST":
      return true;
    case "DENTIST":
      return appointment.dentist.user.id === user.id;
    case "PATIENT":
      return appointment.patient.user.id === user.id;
    default:
      return false;
  }
}
