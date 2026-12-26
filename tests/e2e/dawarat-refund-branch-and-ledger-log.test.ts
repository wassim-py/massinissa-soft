import { describe, test, expect } from "./helpers/runner";
import { readSourceFile } from "./helpers/moduleLoader";
import { formatVoucherDisplay } from "../../src/lib/voucherUtils";

export async function runDawaratRefundLedgerTests() {
  await describe("Dawarat & Cross-Branch Refunds: Disbursing Branch Attribution & Daily Ledger Log", async () => {
    test("DRL-01: createRefund resolves disbursing branch via resolveRefundDisbursingBranchId (not original voucher.issuingBranchId)", () => {
      const actionsSource = readSourceFile("src/lib/actions.ts");
      expect(actionsSource.includes("async function resolveRefundDisbursingBranchId(")).toBe(true);

      const refundStart = actionsSource.indexOf("export const createRefund = async");
      const nextSection = actionsSource.indexOf("// WORKSHOP ACTIONS & HELPERS", refundStart);
      expect(refundStart).toBeGreaterThan(0);
      expect(nextSection).toBeGreaterThan(refundStart);

      const refundBody = actionsSource.slice(refundStart, nextSection);

      // Must call resolveRefundDisbursingBranchId for both transfer and voucher refunds
      const calls = refundBody.match(/resolveRefundDisbursingBranchId\(/g) || [];
      expect(calls.length).toBeGreaterThan(1);

      // Branch B must NOT hardcode const refundBranchId = voucher.issuingBranchId
      expect(refundBody.includes("const refundBranchId = voucher.issuingBranchId")).toBe(false);

      // Branch B refund voucher & DailyLedger must use refundBranchId
      expect(refundBody.includes("issuingBranchId: refundBranchId,")).toBe(true);
      expect(
        /await upsertDailyLedger\(tx,\s*\{\s*branchId:\s*refundBranchId,\s*date:\s*new Date\(\),\s*type:\s*"REFUND"/.test(
          refundBody
        )
      ).toBe(true);
    });

    test("DRL-02: removeRevisionVisitorAction attributes cross-branch refunds to the disbursing branch", () => {
      const actionsSource = readSourceFile("src/lib/actions.ts");
      const fnStart = actionsSource.indexOf("export async function removeRevisionVisitorAction");
      const fnEnd = actionsSource.indexOf("export async function", fnStart + 10);
      const fnBody = actionsSource.slice(fnStart, fnEnd > fnStart ? fnEnd : fnStart + 8000);

      expect(fnBody.includes("resolveRefundDisbursingBranchId(")).toBe(true);
      expect(fnBody.includes("canVoidSameCashbox")).toBe(true);
      expect(fnBody.includes("issuingBranchId: refundBranchId")).toBe(true);
      expect(fnBody.includes("branchId: refundBranchId")).toBe(true);
    });

    test("DRL-03: syncDailyLedgerFromVouchers and financeTreasury attribute refunds to refundVoucher.issuingBranchId", () => {
      const ledgerSource = readSourceFile("src/lib/ledger.ts");
      expect(ledgerSource.includes("isRefund: true")).toBe(true);
      expect(ledgerSource.includes("const branchId = rv.issuingBranchId")).toBe(true);
      expect(ledgerSource.includes("refundVouchers: { none: { isVoided: false } }")).toBe(true);

      const treasurySource = readSourceFile("src/lib/financeTreasury.ts");
      expect(treasurySource.includes("isRefund: true")).toBe(true);
      expect(treasurySource.includes("refundVouchers: { none: { isVoided: false } }")).toBe(true);

      const syncScript = readSourceFile("scripts/sync-database-payments.js");
      expect(syncScript.includes("isRefund: true")).toBe(true);
      expect(syncScript.includes("const branchId = rv.issuingBranchId")).toBe(true);
    });

    test("DRL-04: getDailyBranchLedgerData includes active refund vouchers (no isRefund: false exclusion)", () => {
      const revenueSource = readSourceFile("src/lib/revenue.ts");
      const fnStart = revenueSource.indexOf("export async function getDailyBranchLedgerData");
      expect(fnStart).toBeGreaterThan(0);
      const fnBody = revenueSource.slice(fnStart);

      // Must NOT blindly exclude all refunds from allDayVouchers
      expect(/allDayVouchers[\s\S]*?prisma\.voucher\.findMany\(\{[\s\S]*?isVoided:\s*false,\s*isRefund:\s*false/.test(fnBody)).toBe(false);

      // Must include active vouchers (payments AND refunds) + same-day full-refunded originals
      expect(fnBody.includes('{ isVoided: false }')).toBe(true);
      expect(fnBody.includes('{ status: "REFUNDED", isRefund: false }')).toBe(true);
      expect(fnBody.includes("isWorkshop: Boolean(v.workshopId || v.paymentType === \"WORKSHOP\")")).toBe(true);
    });

    test("DRL-05: daily-ledger/page.tsx renders negative refund amounts and danger badges for local and cross-branch refunds", () => {
      const pageSource = readSourceFile("src/app/[locale]/(dashboard)/list/daily-ledger/page.tsx");
      expect(pageSource.includes("v.isRefund")).toBe(true);
      expect(pageSource.includes('v.status === "REFUNDED"')).toBe(true);
      expect(pageSource.includes("item.isRefund")).toBe(true);
      expect(pageSource.includes("-${formatDZD(item.amount, locale)} (en caisse)")).toBe(true);
    });

    test("DRL-06: formatVoucherDisplay renders Dawarat refund vouchers with branch, DAWARAT, and BON REMBOURSEMENT", () => {
      const formatted = formatVoucherDisplay(
        {
          id: 12014,
          number: 39,
          issuedAt: new Date("2026-12-26T10:57:32.411Z"),
          paymentType: "WORKSHOP",
          workshopId: 14,
          isRefund: true,
          issuingBranchId: 3,
          targetBranchId: 3,
          series: {
            id: 29,
            scope: "REFUND",
            issuingBranch: { name: "AMPHI" },
          },
        },
        {
          branchName: "AMPHI",
          isWorkshop: true,
        }
      );

      expect(formatted).toBe("AMPHI DAWARAT BON REMBOURSEMENT 39 (26/12/2026)");
    });
  });
}

if (process.argv[1]?.endsWith("dawarat-refund-branch-and-ledger-log.test.ts")) {
  runDawaratRefundLedgerTests().then(async () => {
    const { runner } = require("./helpers/runner");
    await runner.runQueuedTests();
    const ok = runner.printSummaryReport();
    process.exit(ok ? 0 : 1);
  });
}
