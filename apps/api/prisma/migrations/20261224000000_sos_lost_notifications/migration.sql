-- Location safety features: create the shared-location table if the database
-- does not have it yet, including SOS, retained last-known positions and
-- lost-phone reports. Also adds notification types used to alert every member.
CREATE TABLE IF NOT EXISTS `MemberLocation` (
    `id` VARCHAR(191) NOT NULL,
    `tripId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `latitude` DECIMAL(9, 6) NOT NULL,
    `longitude` DECIMAL(9, 6) NOT NULL,
    `accuracyMeters` INTEGER NULL,
    `capturedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `sosAt` DATETIME(3) NULL,
    `sosNote` VARCHAR(200) NULL,
    `sharingStoppedAt` DATETIME(3) NULL,
    `keepUntil` DATETIME(3) NULL,
    `lostAt` DATETIME(3) NULL,
    `lostByUserId` VARCHAR(191) NULL,
    `lostNote` VARCHAR(160) NULL,

    UNIQUE INDEX `MemberLocation_tripId_userId_key`(`tripId`, `userId`),
    INDEX `MemberLocation_tripId_updatedAt_idx`(`tripId`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `Notification`
  MODIFY COLUMN `type` ENUM(
    'MEMBER_JOINED',
    'EXPENSE_CREATED',
    'EXPENSE_UPDATED',
    'LOCATION_CONFIRMATION_REQUESTED',
    'BUDGET_APPROACHING',
    'BUDGET_EXCEEDED',
    'SETTLEMENT_GENERATED',
    'SETTLEMENT_ACCEPTED',
    'SETTLEMENT_DISPUTED',
    'PAYMENT_INITIATED',
    'PAYMENT_CONFIRMED',
    'PAYMENT_DISPUTE_RESOLVED',
    'PAYMENT_REFUNDED',
    'TRIP_CLOSED',
    'SOS_ALERT',
    'LOST_PHONE_REPORTED'
  ) NOT NULL;
