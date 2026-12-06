-- AlterTable
ALTER TABLE "ambulance_requests" ADD COLUMN     "trackingTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN     "trackingTokenHash" VARCHAR(128);

-- AlterTable
ALTER TABLE "medical_documents" ADD COLUMN     "encryptionAlgorithm" VARCHAR(40),
ADD COLUMN     "encryptionAuthTag" VARCHAR(64),
ADD COLUMN     "encryptionIv" VARCHAR(64),
ADD COLUMN     "encryptionKeyId" VARCHAR(64),
ADD COLUMN     "wrappedDek" TEXT;

-- AlterTable
ALTER TABLE "medical_record_accesses" ADD COLUMN     "redeemedByUserId" VARCHAR(100),
ADD COLUMN     "scope" VARCHAR(60) NOT NULL DEFAULT 'READ_VAULT';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "privacyPolicyAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "privacyPolicyVersion" VARCHAR(40),
ADD COLUMN     "tokenVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "emergency_access_grants" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "caseReference" VARCHAR(100) NOT NULL,
    "scope" VARCHAR(60) NOT NULL DEFAULT 'EMERGENCY_MINIMUM',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "reviewedByUserId" VARCHAR(100),
    "reviewStatus" VARCHAR(30) NOT NULL DEFAULT 'PENDING_REVIEW',

    CONSTRAINT "emergency_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "emergency_access_grants_patientId_expiresAt_idx" ON "emergency_access_grants"("patientId", "expiresAt");

-- CreateIndex
CREATE INDEX "emergency_access_grants_requesterId_idx" ON "emergency_access_grants"("requesterId");

-- AddForeignKey
ALTER TABLE "emergency_access_grants" ADD CONSTRAINT "emergency_access_grants_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_access_grants" ADD CONSTRAINT "emergency_access_grants_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
