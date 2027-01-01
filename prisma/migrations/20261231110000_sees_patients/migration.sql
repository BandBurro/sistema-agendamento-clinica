-- AlterTable
ALTER TABLE "Dentist" ADD COLUMN     "seesPatients" BOOLEAN NOT NULL DEFAULT true;

-- People who stopped being professionals could still be booked
UPDATE "Dentist" SET "seesPatients" = false
FROM "User" WHERE "User"."id" = "Dentist"."userId" AND "User"."role" IN ('RECEPTIONIST', 'PATIENT');
