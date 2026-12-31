-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "externalId" TEXT,
ALTER COLUMN "appointmentId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ExternalAppointment" (
    "id" TEXT NOT NULL,
    "lastEventId" TEXT NOT NULL,
    "lastEventAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalAppointment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_externalId_idx" ON "Notification"("externalId");
