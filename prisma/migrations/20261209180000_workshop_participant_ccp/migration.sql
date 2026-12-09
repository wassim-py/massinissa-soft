-- Add CCP payment tracking fields to WorkshopParticipant (never added to DailyLedger)
ALTER TABLE "WorkshopParticipant" ADD COLUMN IF NOT EXISTS "isCcpPaid" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WorkshopParticipant" ADD COLUMN IF NOT EXISTS "ccpPaidAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "WorkshopParticipant" ADD COLUMN IF NOT EXISTS "ccpPaidAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "WorkshopParticipant_isCcpPaid_ccpPaidAt_idx" ON "WorkshopParticipant"("isCcpPaid", "ccpPaidAt");
