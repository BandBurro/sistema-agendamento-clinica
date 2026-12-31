-- AlterTable
ALTER TABLE "Dentist" ADD COLUMN     "room" TEXT;

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "arrivedAt" TIMESTAMP(3),
ADD COLUMN     "calledAt" TIMESTAMP(3);
