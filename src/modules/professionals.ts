/** Who sees patients: everyone with the role DENTIST, and the admins who also do. */
import type { Prisma, Role } from "@/generated/prisma/client";
import { clinicToday, dateToDb } from "@/lib/clinic-time";
import { FREES_TIME } from "@/types";
import { NEW_DENTIST } from "./appointments/rules";

/** Professionals who can be given new appointments. */
export const BOOKABLE = {
  seesPatients: true,
  user: { active: true },
} satisfies Prisma.DentistWhereInput;

/** Professionals with something to show on a calendar, also after they stopped. */
export const HAS_CALENDAR = {
  OR: [{ seesPatients: true }, { appointments: { some: {} } }],
} satisfies Prisma.DentistWhereInput;

/** Puts the calendar of whoever is looking first. */
export const ownFirst = <T extends { userId: string }>(dentists: T[], userId: string): T[] => [
  ...dentists.filter((d) => d.userId === userId),
  ...dentists.filter((d) => d.userId !== userId),
];

/** Whether someone sees patients after a change. Only for an admin is it a choice. */
export const seesPatientsAs = (role: Role, chosen: boolean) =>
  role === "DENTIST" || (role === "ADMIN" && chosen);

/** Makes a user's professional record match, and keeps it when they stop. */
export async function setSeesPatients(
  tx: Prisma.TransactionClient,
  userId: string,
  seesPatients: boolean
) {
  if (!seesPatients) {
    await tx.dentist.updateMany({ where: { userId }, data: { seesPatients } });
    return;
  }
  await tx.dentist.upsert({
    where: { userId },
    update: { seesPatients },
    create: { userId, ...NEW_DENTIST },
  });
}

/** Appointments still to happen with this user, which somebody must move when they stop. */
export const upcomingWith = (tx: Prisma.TransactionClient, userId: string) =>
  tx.appointment.count({
    where: {
      dentist: { userId },
      date: { gte: dateToDb(clinicToday()) },
      status: { notIn: [...FREES_TIME, "COMPLETED"] },
    },
  });
