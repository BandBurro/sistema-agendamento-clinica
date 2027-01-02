-- CreateEnum
CREATE TYPE "PrivacyChannel" AS ENUM ('ONLINE', 'STAFF', 'WHATSAPP');

-- AlterTable
ALTER TABLE "Patient" ADD COLUMN     "privacyVia" "PrivacyChannel";

-- Until now only online sign-up recorded it. Patients nobody asked stay null
UPDATE "Patient" SET "privacyVia" = 'ONLINE' WHERE "privacyAcceptedAt" IS NOT NULL;
