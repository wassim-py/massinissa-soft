-- Add paidAt timestamp to Payslip for accurate cashout date-range filtering
ALTER TABLE "Payslip" ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Payslip_paidAt_idx" ON "Payslip"("paidAt");
CREATE INDEX IF NOT EXISTS "Payslip_personType_paidAt_idx" ON "Payslip"("personType", "paidAt");

-- Backfill existing confirmed/paid/validated payslips using noon UTC of their PayrollRun periodEnd calendar day
-- (PayrollRun.periodEnd is stored as 23:59:59.999Z which would roll over to the next day in Africa/Algiers UTC+1)
UPDATE "Payslip" p
SET "paidAt" = date_trunc('day', r."periodEnd") + interval '12 hours'
FROM "PayrollRun" r
WHERE p."payrollRunId" = r.id
  AND r.status IN ('PAID', 'VALIDATED', 'CONFIRMED')
  AND (p."paidAt" IS NULL OR p."paidAt" = r."periodEnd");
