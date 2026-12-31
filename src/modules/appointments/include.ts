/** What a screen needs about an appointment. Medical notes and addresses stay behind. */
export const APPOINTMENT_INCLUDE = {
  patient: {
    select: {
      id: true,
      phone: true,
      user: { select: { id: true, name: true, email: true } },
    },
  },
  dentist: {
    select: {
      id: true,
      specialty: true,
      room: true,
      user: { select: { id: true, name: true, email: true } },
    },
  },
  waitlistEntry: { select: { id: true } },
  service: { select: { id: true, name: true } },
} as const;
