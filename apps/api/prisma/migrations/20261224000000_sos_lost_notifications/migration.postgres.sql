-- PostgreSQL counterpart of the MySQL migration. Apply this to the hosted
-- PostgreSQL database before deploying the location / SOS / lost-phone code.
CREATE TABLE IF NOT EXISTS "MemberLocation" (
  "id" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "latitude" DECIMAL(9, 6) NOT NULL,
  "longitude" DECIMAL(9, 6) NOT NULL,
  "accuracyMeters" INTEGER,
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "sosAt" TIMESTAMP(3),
  "sosNote" VARCHAR(200),
  "sharingStoppedAt" TIMESTAMP(3),
  "keepUntil" TIMESTAMP(3),
  "lostAt" TIMESTAMP(3),
  "lostByUserId" TEXT,
  "lostNote" VARCHAR(160),
  CONSTRAINT "MemberLocation_pkey" PRIMARY KEY ("id")
);

-- In case an older deployment already created the base table.
ALTER TABLE "MemberLocation"
  ADD COLUMN IF NOT EXISTS "sosAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sosNote" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "sharingStoppedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "keepUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lostAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lostByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "lostNote" VARCHAR(160);

CREATE UNIQUE INDEX IF NOT EXISTS "MemberLocation_tripId_userId_key"
  ON "MemberLocation"("tripId", "userId");
CREATE INDEX IF NOT EXISTS "MemberLocation_tripId_updatedAt_idx"
  ON "MemberLocation"("tripId", "updatedAt");

DO $$ BEGIN
  ALTER TABLE "MemberLocation" ADD CONSTRAINT "MemberLocation_tripId_fkey"
    FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "MemberLocation" ADD CONSTRAINT "MemberLocation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SOS_ALERT';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'LOST_PHONE_REPORTED';
