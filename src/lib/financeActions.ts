"use server";

import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { revalidateFinancialRoutes } from "@/lib/revalidation";
import { getAlgiersDayBounds, getAlgiersDateInfo } from "@/lib/algiersDate";
import { normalizeOutcomeFundingSource, FINANCE_SECTIONS, type FinanceSectionId } from "@/lib/financeConstants";
import { syncOutcomeWithCaisseNoire, cleanupCaisseNoireLinks } from "@/lib/caisseNoireSync";
import {
  getFinanceTreasurySummary,
  parseFinanceActionDate,
  type SectionBalanceSummary,
} from "@/lib/financeTreasury";

function safeRevalidate(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside request context
  }
}

// =================================================================
// 1. DÉPENSES QUOTIDIENNES (DAILY EXPENSES)
// =================================================================

export async function createDailyExpenseAction(data: {
  amount: number;
  description: string;
  category?: string;
  fundingSource?: string | null;
  branchId?: number | null;
  date?: string | Date;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    if (!data.amount || Number(data.amount) <= 0) {
      return { success: false, error: true, message: "Le montant doit être supérieur à 0 / يجب أن يكون المبلغ أكبر من 0." };
    }
    if (!data.description?.trim()) {
      return { success: false, error: true, message: "La description est obligatoire / البيان أو الوصف إجباري." };
    }

    const fundingSource = normalizeOutcomeFundingSource(data.fundingSource);
    const expenseDate = parseFinanceActionDate(data.date);
    const amountNum = Number(data.amount);
    const description = data.description.trim();

    const expense = await prisma.$transaction(async (tx) => {
      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        fundingSource,
        isDisbursed: true,
        amount: amountNum,
        description: `[Dépense] ${description}`,
        date: expenseDate,
        recordedBy: session.userId || "owner",
      });

      return tx.dailyExpense.create({
        data: {
          amount: new Prisma.Decimal(amountNum),
          description,
          category: data.category?.trim() || "GENERAL",
          fundingSource,
          caisseNoireTxId: cnTxId,
          branchId: data.branchId ? Number(data.branchId) : null,
          date: expenseDate,
          recordedBy: session.userId || "owner",
        },
      });
    });

    await revalidateFinancialRoutes({
      branchId: data.branchId ? Number(data.branchId) : null,
    });
    return { success: true, error: false, message: "Dépense enregistrée avec succès / تم تسجيل النفقة بنجاح.", expense };
  } catch (err: any) {
    console.error("createDailyExpenseAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de l'enregistrement de la dépense." };
  }
}

export async function updateDailyExpenseAction(
  id: number,
  data: {
    amount?: number;
    description?: string;
    category?: string;
    fundingSource?: string | null;
    branchId?: number | null;
    date?: string | Date;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const expense = await prisma.$transaction(async (tx) => {
      const existing = await tx.dailyExpense.findUnique({ where: { id } });
      if (!existing) {
        throw new Error("Dépense introuvable.");
      }

      const nextAmount = data.amount !== undefined ? Number(data.amount) : Number(existing.amount);
      const nextDescription = data.description !== undefined ? data.description.trim() : existing.description;
      const nextCategory = data.category !== undefined ? data.category.trim() : existing.category;
      const nextBranchId = data.branchId !== undefined ? (data.branchId ? Number(data.branchId) : null) : existing.branchId;
      const nextDate = data.date !== undefined ? parseFinanceActionDate(data.date) : existing.date;
      const nextFundingSource =
        data.fundingSource !== undefined
          ? normalizeOutcomeFundingSource(data.fundingSource)
          : normalizeOutcomeFundingSource(existing.fundingSource);

      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        existingTxId: existing.caisseNoireTxId,
        fundingSource: nextFundingSource,
        isDisbursed: true,
        amount: nextAmount,
        description: `[Dépense] ${nextDescription}`,
        date: nextDate,
        recordedBy: session.userId || "owner",
      });

      return tx.dailyExpense.update({
        where: { id },
        data: {
          amount: new Prisma.Decimal(nextAmount),
          description: nextDescription,
          category: nextCategory,
          fundingSource: nextFundingSource,
          caisseNoireTxId: cnTxId,
          branchId: nextBranchId,
          date: nextDate,
        },
      });
    });

    await revalidateFinancialRoutes({
      branchId: expense.branchId ? Number(expense.branchId) : null,
    });
    return { success: true, error: false, message: "Dépense mise à jour avec succès / تم تحديث النفقة بنجاح.", expense };
  } catch (err: any) {
    console.error("updateDailyExpenseAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la modification de la dépense." };
  }
}

export async function deleteDailyExpenseAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const existing = await tx.dailyExpense.findUnique({ where: { id } });
      if (!existing) {
        throw new Error("Dépense introuvable.");
      }
      await cleanupCaisseNoireLinks(tx, [existing.caisseNoireTxId]);
      return tx.dailyExpense.delete({ where: { id } });
    });

    await revalidateFinancialRoutes({
      branchId: deleted.branchId ? Number(deleted.branchId) : null,
    });
    return { success: true, error: false, message: "Dépense supprimée avec succès / تم حذف النفقة بنجاح." };
  } catch (err: any) {
    console.error("deleteDailyExpenseAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la suppression de la dépense." };
  }
}

// =================================================================
// 2. CAISSE NOIRE (OWNER'S PRIVATE WALLET)
// =================================================================

export async function createCaisseNoireTransactionAction(data: {
  type: "DEPOSIT" | "WITHDRAWAL";
  amount: number;
  description: string;
  date?: string | Date;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    if (!data.amount || Number(data.amount) <= 0) {
      return { success: false, error: true, message: "Le montant doit être supérieur à 0." };
    }
    if (!data.description?.trim()) {
      return { success: false, error: true, message: "La description est obligatoire." };
    }

    const tx = await prisma.caisseNoireTransaction.create({
      data: {
        type: data.type === "WITHDRAWAL" ? "WITHDRAWAL" : "DEPOSIT",
        amount: new Prisma.Decimal(data.amount),
        description: data.description.trim(),
        date: parseFinanceActionDate(data.date),
        recordedBy: session.userId || "owner",
      },
    });

    await revalidateFinancialRoutes();
    return {
      success: true,
      error: false,
      message: data.type === "DEPOSIT" ? "Fonds ajoutés à la Caisse Noire avec succès." : "Retrait enregistré avec succès.",
      transaction: tx,
    };
  } catch (err: any) {
    console.error("createCaisseNoireTransactionAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de l'enregistrement de l'opération." };
  }
}

async function findCaisseNoireTxLinkOrigin(txId: number): Promise<string | null> {
  const [st, exp, sp, sa, ps, tsa] = await Promise.all([
    prisma.sectionTransfer.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
    prisma.dailyExpense.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
    prisma.staffPayroll.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
    prisma.staffAdvance.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
    prisma.payslip.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
    prisma.salaryAdvance.findFirst({ where: { caisseNoireTxId: txId }, select: { id: true } }),
  ]);
  if (st) return "Transfert Inter-Sections / تحويل بين الأقسام";
  if (exp) return "Dépense Quotidienne / نفقة يومية";
  if (sp) return "Salaire Personnel / راتب موظف";
  if (sa) return "Avance Personnel / تسبيق موظف";
  if (ps) return "Paie Enseignant / راتب أستاذ";
  if (tsa) return "Avance Enseignant / تسبيق أستاذ";
  return null;
}

export async function updateCaisseNoireTransactionAction(
  id: number,
  data: {
    type?: "DEPOSIT" | "WITHDRAWAL";
    amount?: number;
    description?: string;
    date?: string | Date;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const linkOrigin = await findCaisseNoireTxLinkOrigin(id);
    if (linkOrigin) {
      return {
        success: false,
        error: true,
        message: `Cette opération est synchronisée automatiquement depuis [${linkOrigin}]. Modifiez-la depuis sa section d'origine. / هذه العملية مرتبطة تلقائياً بـ [${linkOrigin}]، يرجى تعديلها من قسمها الأصلي.`,
      };
    }

    if (data.amount !== undefined && Number(data.amount) <= 0) {
      return { success: false, error: true, message: "Le montant doit être supérieur à 0 / يجب أن يكون المبلغ أكبر من 0." };
    }
    if (data.description !== undefined && !data.description.trim()) {
      return { success: false, error: true, message: "La description est obligatoire / البيان أو الوصف إجباري." };
    }

    const tx = await prisma.caisseNoireTransaction.update({
      where: { id },
      data: {
        ...(data.type !== undefined ? { type: data.type === "WITHDRAWAL" ? "WITHDRAWAL" : "DEPOSIT" } : {}),
        ...(data.amount !== undefined ? { amount: new Prisma.Decimal(data.amount) } : {}),
        ...(data.description !== undefined ? { description: data.description.trim() } : {}),
        ...(data.date !== undefined ? { date: parseFinanceActionDate(data.date) } : {}),
      },
    });

    await revalidateFinancialRoutes();
    return {
      success: true,
      error: false,
      message: "Transaction mise à jour avec succès / تم تحديث المعاملة بنجاح.",
      transaction: tx,
    };
  } catch (err: any) {
    console.error("updateCaisseNoireTransactionAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la modification de la transaction." };
  }
}

export async function deleteCaisseNoireTransactionAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const linkOrigin = await findCaisseNoireTxLinkOrigin(id);
    if (linkOrigin) {
      return {
        success: false,
        error: true,
        message: `Cette opération est liée à [${linkOrigin}]. Annulez-la depuis sa section d'origine pour garder les soldes cohérents. / هذه العملية مرتبطة بـ [${linkOrigin}]، يرجى إلغاؤها من قسمها الأصلي للحفاظ على توازن الأرصدة.`,
      };
    }

    await prisma.caisseNoireTransaction.delete({
      where: { id },
    });

    await revalidateFinancialRoutes();
    return {
      success: true,
      error: false,
      message: "Transaction supprimée avec succès / تم حذف المعاملة بنجاح.",
    };
  } catch (err: any) {
    console.error("deleteCaisseNoireTransactionAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la suppression de la transaction." };
  }
}

export type CaisseNoireTxOrigin =
  | "MANUAL"
  | "TRANSFER"
  | "EXPENSE"
  | "STAFF_PAYROLL"
  | "STAFF_ADVANCE"
  | "TEACHER_PAYSLIP"
  | "TEACHER_ADVANCE";

export async function getCaisseNoireSummary(options?: {
  dateFrom?: string | null;
  dateTo?: string | null;
}) {
  const hasDateRange = Boolean(options?.dateFrom || options?.dateTo);
  const dateFromStr = options?.dateFrom || options?.dateTo || null;
  const dateToStr = options?.dateTo || options?.dateFrom || null;

  let where: Prisma.CaisseNoireTransactionWhereInput = {};
  let startUtc: Date | null = null;
  if (hasDateRange && dateFromStr && dateToStr) {
    const orderedFrom = dateFromStr <= dateToStr ? dateFromStr : dateToStr;
    const orderedTo = dateFromStr <= dateToStr ? dateToStr : dateFromStr;
    startUtc = getAlgiersDayBounds(orderedFrom).startUtc;
    where = {
      date: {
        gte: startUtc,
        lte: getAlgiersDayBounds(orderedTo).endUtc,
      },
    };
  }

  const [transactions, openingRows] = await Promise.all([
    prisma.caisseNoireTransaction.findMany({
      where,
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(hasDateRange ? {} : { take: 200 }),
      include: {
        sectionTransfers: { select: { id: true } },
      },
    }),
    hasDateRange && startUtc
      ? prisma.caisseNoireTransaction.findMany({
          where: { date: { lt: startUtc } },
          select: { type: true, amount: true },
        })
      : Promise.resolve([]),
  ]);

  const txIds = transactions.map((t) => t.id);

  // Resolve origin links in one parallel batch so UI displays badges & protects synced entries
  const [linkedExpenses, linkedStaffPayrolls, linkedStaffAdvances, linkedPayslips, linkedSalaryAdvances] =
    txIds.length > 0
      ? await Promise.all([
          prisma.dailyExpense.findMany({
            where: { caisseNoireTxId: { in: txIds } },
            select: { caisseNoireTxId: true },
          }),
          prisma.staffPayroll.findMany({
            where: { caisseNoireTxId: { in: txIds } },
            select: { caisseNoireTxId: true },
          }),
          prisma.staffAdvance.findMany({
            where: { caisseNoireTxId: { in: txIds } },
            select: { caisseNoireTxId: true },
          }),
          prisma.payslip.findMany({
            where: { caisseNoireTxId: { in: txIds } },
            select: { caisseNoireTxId: true },
          }),
          prisma.salaryAdvance.findMany({
            where: { caisseNoireTxId: { in: txIds } },
            select: { caisseNoireTxId: true },
          }),
        ])
      : [[], [], [], [], []];

  const expenseTxSet = new Set(linkedExpenses.map((x) => x.caisseNoireTxId).filter(Boolean));
  const staffPayrollTxSet = new Set(linkedStaffPayrolls.map((x) => x.caisseNoireTxId).filter(Boolean));
  const staffAdvanceTxSet = new Set(linkedStaffAdvances.map((x) => x.caisseNoireTxId).filter(Boolean));
  const payslipTxSet = new Set(linkedPayslips.map((x) => x.caisseNoireTxId).filter(Boolean));
  const salaryAdvanceTxSet = new Set(linkedSalaryAdvances.map((x) => x.caisseNoireTxId).filter(Boolean));

  const totalsRows = hasDateRange
    ? transactions
    : await prisma.caisseNoireTransaction.findMany({
        select: { type: true, amount: true },
      });

  let openingBalance = 0;
  for (const r of openingRows) {
    const amt = Number(r.amount);
    openingBalance += r.type === "DEPOSIT" ? amt : -amt;
  }

  let periodNet = 0;
  let totalDeposited = 0;
  let totalWithdrawn = 0;

  for (const t of totalsRows) {
    const amt = Number(t.amount);
    if (t.type === "DEPOSIT") {
      periodNet += amt;
      totalDeposited += amt;
    } else {
      periodNet -= amt;
      totalWithdrawn += amt;
    }
  }

  // Cumulative balance as of dateTo (openingBalance + periodDeposits - periodWithdrawals)
  const balance = Math.round((openingBalance + periodNet + Number.EPSILON) * 100) / 100;

  return {
    balance,
    openingBalance: Math.round((openingBalance + Number.EPSILON) * 100) / 100,
    periodNet: Math.round((periodNet + Number.EPSILON) * 100) / 100,
    totalDeposited: Math.round((totalDeposited + Number.EPSILON) * 100) / 100,
    totalWithdrawn: Math.round((totalWithdrawn + Number.EPSILON) * 100) / 100,
    recentTransactions: transactions.map((t) => {
      let linkedOrigin: CaisseNoireTxOrigin = "MANUAL";
      if (t.sectionTransfers.length > 0) linkedOrigin = "TRANSFER";
      else if (expenseTxSet.has(t.id)) linkedOrigin = "EXPENSE";
      else if (staffPayrollTxSet.has(t.id)) linkedOrigin = "STAFF_PAYROLL";
      else if (staffAdvanceTxSet.has(t.id)) linkedOrigin = "STAFF_ADVANCE";
      else if (payslipTxSet.has(t.id)) linkedOrigin = "TEACHER_PAYSLIP";
      else if (salaryAdvanceTxSet.has(t.id)) linkedOrigin = "TEACHER_ADVANCE";

      return {
        id: t.id,
        type: t.type,
        amount: Number(t.amount),
        description: t.description,
        date: t.date,
        recordedBy: t.recordedBy,
        linkedOrigin,
      };
    }),
  };
}

// =================================================================
// 3. STAFF MEMBERS & STAFF MONTHLY PAYROLL
// =================================================================

export async function createStaffMemberAction(data: {
  name: string;
  roleTitle: string;
  phone?: string;
  branchId?: number | null;
  baseSalary?: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    if (!data.name?.trim()) {
      return { success: false, error: true, message: "Le nom est obligatoire." };
    }
    if (!data.roleTitle?.trim()) {
      return { success: false, error: true, message: "La fonction ou le poste est obligatoire." };
    }

    const member = await prisma.staffMember.create({
      data: {
        name: data.name.trim(),
        roleTitle: data.roleTitle.trim(),
        phone: data.phone?.trim() || null,
        branchId: data.branchId ? Number(data.branchId) : null,
        baseSalary: new Prisma.Decimal(data.baseSalary || 0),
        isActive: true,
      },
    });

    safeRevalidate("/list/finance");
    return { success: true, error: false, message: "Membre du personnel ajouté avec succès.", member };
  } catch (err: any) {
    console.error("createStaffMemberAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de l'ajout du membre du personnel." };
  }
}

export async function updateStaffMemberAction(
  id: number,
  data: {
    name?: string;
    roleTitle?: string;
    phone?: string;
    branchId?: number | null;
    baseSalary?: number;
    isActive?: boolean;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const member = await prisma.staffMember.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name.trim() } : {}),
        ...(data.roleTitle !== undefined ? { roleTitle: data.roleTitle.trim() } : {}),
        ...(data.phone !== undefined ? { phone: data.phone?.trim() || null } : {}),
        ...(data.branchId !== undefined ? { branchId: data.branchId ? Number(data.branchId) : null } : {}),
        ...(data.baseSalary !== undefined ? { baseSalary: new Prisma.Decimal(data.baseSalary) } : {}),
        ...(data.isActive !== undefined ? { isActive: Boolean(data.isActive) } : {}),
      },
    });

    safeRevalidate("/list/finance");
    return { success: true, error: false, message: "Informations du membre mises à jour.", member };
  } catch (err: any) {
    console.error("updateStaffMemberAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la mise à jour." };
  }
}

export async function deleteStaffMemberAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    await prisma.staffMember.delete({
      where: { id },
    });

    safeRevalidate("/list/finance");
    return { success: true, error: false, message: "Membre du personnel supprimé avec succès." };
  } catch (err: any) {
    console.error("deleteStaffMemberAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la suppression." };
  }
}

export async function recordStaffPayrollAction(data: {
  staffMemberId: number;
  month: number;
  year: number;
  amount: number;
  advance?: number;
  bonus?: number;
  status?: "PAID" | "PENDING";
  fundingSource?: string | null;
  paidAt?: string | Date | null;
  notes?: string;
  updateDefaultBaseSalary?: boolean;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    if (!data.staffMemberId) {
      return { success: false, error: true, message: "Veuillez sélectionner un employé." };
    }
    if (!data.amount || Number(data.amount) <= 0) {
      return { success: false, error: true, message: "Le montant du salaire doit être supérieur à 0." };
    }

    const bonusValue = Math.max(0, Number(data.bonus || 0));
    const advanceValue = Math.max(0, Number(data.advance || 0));
    const statusValue = data.status || "PAID";
    const fundingSource = normalizeOutcomeFundingSource(data.fundingSource);
    const netDisbursed = Math.max(0, Number(data.amount) - advanceValue + bonusValue);
    const paidAtDate =
      statusValue === "PENDING"
        ? null
        : data.paidAt
          ? parseFinanceActionDate(data.paidAt)
          : new Date();

    const payroll = await prisma.$transaction(async (tx) => {
      const staffMemberId = Number(data.staffMemberId);
      const month = Number(data.month);
      const year = Number(data.year);
      const staff = await tx.staffMember.findUnique({
        where: { id: staffMemberId },
        select: { name: true },
      });
      const existing = await tx.staffPayroll.findUnique({
        where: { staffMemberId_month_year: { staffMemberId, month, year } },
        select: { caisseNoireTxId: true },
      });

      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        existingTxId: existing?.caisseNoireTxId,
        fundingSource,
        isDisbursed: statusValue === "PAID",
        amount: netDisbursed,
        description: `[Salaire Personnel] ${staff?.name || `#${staffMemberId}`} (${String(month).padStart(2, "0")}/${year})`,
        date: paidAtDate || new Date(),
        recordedBy: session.userId || "owner",
      });

      const saved = await tx.staffPayroll.upsert({
        where: {
          staffMemberId_month_year: {
            staffMemberId,
            month,
            year,
          },
        },
        create: {
          staffMemberId,
          month,
          year,
          amount: new Prisma.Decimal(data.amount),
          advance: new Prisma.Decimal(advanceValue),
          bonus: new Prisma.Decimal(bonusValue),
          status: statusValue,
          fundingSource,
          caisseNoireTxId: cnTxId,
          notes: data.notes?.trim() || null,
          recordedBy: session.userId || "owner",
          paidAt: paidAtDate,
        },
        update: {
          amount: new Prisma.Decimal(data.amount),
          advance: new Prisma.Decimal(advanceValue),
          bonus: new Prisma.Decimal(bonusValue),
          status: statusValue,
          fundingSource,
          caisseNoireTxId: cnTxId,
          notes: data.notes?.trim() || null,
          paidAt: paidAtDate,
        },
      });

      if (data.updateDefaultBaseSalary) {
        await tx.staffMember.update({
          where: { id: staffMemberId },
          data: { baseSalary: new Prisma.Decimal(data.amount) },
        });
      }

      return saved;
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Salaire du personnel enregistré avec succès.", payroll };
  } catch (err: any) {
    console.error("recordStaffPayrollAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de l'enregistrement du salaire." };
  }
}

export async function updateStaffPayrollAction(
  id: number,
  data: {
    staffMemberId?: number;
    month?: number;
    year?: number;
    amount?: number;
    advance?: number;
    bonus?: number;
    status?: "PAID" | "PENDING";
    fundingSource?: string | null;
    paidAt?: string | Date | null;
    notes?: string;
    updateDefaultBaseSalary?: boolean;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const payroll = await prisma.$transaction(async (tx) => {
      const existing = await tx.staffPayroll.findUnique({
        where: { id },
        include: { staffMember: { select: { name: true } } },
      });
      if (!existing) {
        throw new Error("Enregistrement de paie introuvable.");
      }

      const nextAmount = data.amount !== undefined ? Number(data.amount) : Number(existing.amount);
      const nextAdvance = data.advance !== undefined ? Math.max(0, Number(data.advance)) : Number(existing.advance);
      const nextBonus = data.bonus !== undefined ? Math.max(0, Number(data.bonus)) : Number(existing.bonus);
      const nextMonth = data.month !== undefined ? Number(data.month) : existing.month;
      const nextYear = data.year !== undefined ? Number(data.year) : existing.year;
      const nextStatus = data.status !== undefined ? data.status : existing.status;
      const nextFundingSource =
        data.fundingSource !== undefined
          ? normalizeOutcomeFundingSource(data.fundingSource)
          : normalizeOutcomeFundingSource(existing.fundingSource);
      const nextPaidAt =
        nextStatus === "PENDING"
          ? null
          : data.paidAt !== undefined
            ? (data.paidAt ? parseFinanceActionDate(data.paidAt) : new Date())
            : existing.paidAt || new Date();
      const netDisbursed = Math.max(0, nextAmount - nextAdvance + nextBonus);

      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        existingTxId: existing.caisseNoireTxId,
        fundingSource: nextFundingSource,
        isDisbursed: nextStatus === "PAID",
        amount: netDisbursed,
        description: `[Salaire Personnel] ${existing.staffMember?.name || `#${existing.staffMemberId}`} (${String(nextMonth).padStart(2, "0")}/${nextYear})`,
        date: nextPaidAt || new Date(),
        recordedBy: session.userId || "owner",
      });

      const updated = await tx.staffPayroll.update({
        where: { id },
        data: {
          amount: new Prisma.Decimal(nextAmount),
          advance: new Prisma.Decimal(nextAdvance),
          bonus: new Prisma.Decimal(nextBonus),
          month: nextMonth,
          year: nextYear,
          status: nextStatus,
          paidAt: nextPaidAt,
          fundingSource: nextFundingSource,
          caisseNoireTxId: cnTxId,
          ...(data.notes !== undefined ? { notes: data.notes?.trim() || null } : {}),
        },
      });

      if (data.updateDefaultBaseSalary && data.amount && (data.staffMemberId || updated.staffMemberId)) {
        await tx.staffMember.update({
          where: { id: data.staffMemberId || updated.staffMemberId },
          data: { baseSalary: new Prisma.Decimal(data.amount) },
        });
      }

      return updated;
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Règlement du salaire mis à jour avec succès.", payroll };
  } catch (err: any) {
    console.error("updateStaffPayrollAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la modification du salaire." };
  }
}

export async function deleteStaffPayrollAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    await prisma.$transaction(async (tx) => {
      const existing = await tx.staffPayroll.findUnique({ where: { id }, select: { caisseNoireTxId: true } });
      if (existing?.caisseNoireTxId) {
        await cleanupCaisseNoireLinks(tx, [existing.caisseNoireTxId]);
      }
      await tx.staffPayroll.delete({
        where: { id },
      });
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Règlement de salaire supprimé avec succès." };
  } catch (err: any) {
    console.error("deleteStaffPayrollAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la suppression." };
  }
}

// =================================================================
// 4. STAFF SALARY ADVANCES (AVANCES SUR SALAIRE DU PERSONNEL)
// =================================================================

export async function recordStaffAdvanceAction(data: {
  staffMemberId: number;
  amount: number;
  date?: string | Date;
  month?: number;
  year?: number;
  fundingSource?: string | null;
  notes?: string;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    if (!data.staffMemberId) {
      return { success: false, error: true, message: "Veuillez sélectionner un employé." };
    }
    if (!data.amount || Number(data.amount) <= 0) {
      return { success: false, error: true, message: "Le montant de l'avance doit être supérieur à 0." };
    }

    const advanceDate = parseFinanceActionDate(data.date);
    const algiersInfo = getAlgiersDateInfo(advanceDate);
    const targetMonth = data.month ? Number(data.month) : algiersInfo.month;
    const targetYear = data.year ? Number(data.year) : algiersInfo.year;
    const fundingSource = normalizeOutcomeFundingSource(data.fundingSource);
    const amountNum = Number(data.amount);

    const advance = await prisma.$transaction(async (tx) => {
      const staffMemberId = Number(data.staffMemberId);
      const staff = await tx.staffMember.findUnique({ where: { id: staffMemberId }, select: { name: true } });
      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        fundingSource,
        isDisbursed: true,
        amount: amountNum,
        description: `[Avance Personnel] ${staff?.name || `#${staffMemberId}`}${data.notes ? ` — ${data.notes.trim()}` : ""}`,
        date: advanceDate,
        recordedBy: session.userId || "owner",
      });

      return tx.staffAdvance.create({
        data: {
          staffMemberId,
          amount: new Prisma.Decimal(amountNum),
          date: advanceDate,
          month: targetMonth,
          year: targetYear,
          fundingSource,
          caisseNoireTxId: cnTxId,
          notes: data.notes?.trim() || null,
          recordedBy: session.userId || "owner",
        },
      });
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Avance sur salaire enregistrée avec succès.", advance };
  } catch (err: any) {
    console.error("recordStaffAdvanceAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de l'enregistrement de l'avance." };
  }
}

export async function updateStaffAdvanceAction(
  id: number,
  data: {
    staffMemberId?: number;
    amount?: number;
    date?: string | Date;
    month?: number;
    year?: number;
    fundingSource?: string | null;
    notes?: string;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    const advance = await prisma.$transaction(async (tx) => {
      const existing = await tx.staffAdvance.findUnique({ where: { id } });
      if (!existing) {
        throw new Error("Avance introuvable.");
      }
      const nextStaffMemberId = data.staffMemberId !== undefined ? Number(data.staffMemberId) : existing.staffMemberId;
      const nextAmount = data.amount !== undefined ? Number(data.amount) : Number(existing.amount);
      const nextDate = data.date !== undefined ? parseFinanceActionDate(data.date) : existing.date;
      const nextMonth = data.month !== undefined ? Number(data.month) : existing.month;
      const nextYear = data.year !== undefined ? Number(data.year) : existing.year;
      const nextNotes = data.notes !== undefined ? data.notes?.trim() || null : existing.notes;
      const nextFundingSource =
        data.fundingSource !== undefined
          ? normalizeOutcomeFundingSource(data.fundingSource)
          : normalizeOutcomeFundingSource(existing.fundingSource);

      const staff = await tx.staffMember.findUnique({ where: { id: nextStaffMemberId }, select: { name: true } });
      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        existingTxId: existing.caisseNoireTxId,
        fundingSource: nextFundingSource,
        isDisbursed: true,
        amount: nextAmount,
        description: `[Avance Personnel] ${staff?.name || `#${nextStaffMemberId}`}${nextNotes ? ` — ${nextNotes}` : ""}`,
        date: nextDate,
        recordedBy: session.userId || "owner",
      });

      return tx.staffAdvance.update({
        where: { id },
        data: {
          staffMemberId: nextStaffMemberId,
          amount: new Prisma.Decimal(nextAmount),
          date: nextDate,
          month: nextMonth,
          year: nextYear,
          fundingSource: nextFundingSource,
          caisseNoireTxId: cnTxId,
          notes: nextNotes,
        },
      });
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Avance mise à jour avec succès.", advance };
  } catch (err: any) {
    console.error("updateStaffAdvanceAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la modification de l'avance." };
  }
}

export async function deleteStaffAdvanceAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط." };
    }

    await prisma.$transaction(async (tx) => {
      const existing = await tx.staffAdvance.findUnique({ where: { id }, select: { caisseNoireTxId: true } });
      if (existing?.caisseNoireTxId) {
        await cleanupCaisseNoireLinks(tx, [existing.caisseNoireTxId]);
      }
      await tx.staffAdvance.delete({
        where: { id },
      });
    });

    await revalidateFinancialRoutes();
    return { success: true, error: false, message: "Avance supprimée avec succès." };
  } catch (err: any) {
    console.error("deleteStaffAdvanceAction error:", err);
    return { success: false, error: true, message: err.message || "Erreur lors de la suppression." };
  }
}

// =================================================================
// 5. SUIVI DES MANUELS SCOLAIRES (BOOKS FINANCE OVERVIEW)
// =================================================================

export interface BookDropDetail {
  id: number;
  branchId: number;
  branchName: string;
  quantity: number;
  dropDate: string;
  recordedBy: string;
}

export interface BookStudentDetail {
  studentId: string;
  studentName: string;
  studentPhone: string | null;
  globalNumber: number;
  hasPaid: boolean;
  voucherNumber: number | null;
  voucherAmount: number | null;
  voucherDate: string | null;
  hasReceived: boolean;
  receivedAt: string | null;
  receivedBy: string | null;
  className: string | null;
  branchName: string | null;
}

export interface BookItemFinance {
  id: number;
  title: string;
  levelId: number;
  levelName: string;
  trimesterId: number | null;
  trimesterLabel: string | null;
  trimesterName: string | null;
  createdAt: string;
  studentsPaidCount: number;
  studentsReceivedCount: number;
  totalCopiesDeposited: number;
  remainingStock: number;
  drops: BookDropDetail[];
  students: BookStudentDetail[];
}

export interface ClassWithoutBookFinance {
  classId: number;
  className: string;
  levelId: number | null;
  branchName: string;
  vouchersCount: number;
  uniqueStudentsPaidCount: number;
  students: BookStudentDetail[];
}

export interface TeacherBooksFinance {
  teacherId: string;
  teacherName: string;
  teacherPhone: string | null;
  books: BookItemFinance[];
  classesWithoutBook: ClassWithoutBookFinance[];
  totalBooksCount: number;
  totalStudentsPaid: number;
  totalCopiesReceived: number;
  totalCopiesDeposited: number;
  totalRevenue: number;
}

export interface BooksFinanceOverviewResponse {
  success: boolean;
  error?: boolean;
  message?: string;
  data?: {
    totalRevenue: number;
    totalTeachersCount: number;
    totalBooksCount: number;
    totalStudentsPaidCount: number;
    totalCopiesReceivedCount: number;
    totalCopiesDepositedCount: number;
    teachers: TeacherBooksFinance[];
    allBranches: Array<{ id: number; name: string }>;
    allTrimesters: Array<{ id: number; label: string; name: string; status: string }>;
  };
}

export async function getBooksFinanceOverviewAction(options?: {
  dateFrom?: string | null;
  dateTo?: string | null;
  branchId?: number | "all" | null;
}): Promise<BooksFinanceOverviewResponse> {
  try {
    const session = await getAuthSession();
    if (!session.can("view", "finance") || !session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
      };
    }

    const hasDateRange = Boolean(options?.dateFrom || options?.dateTo);
    let dateBounds: { gte: Date; lte: Date } | undefined;
    if (hasDateRange) {
      const fromStr = options?.dateFrom || options?.dateTo || "";
      const toStr = options?.dateTo || options?.dateFrom || "";
      const orderedFrom = fromStr <= toStr ? fromStr : toStr;
      const orderedTo = fromStr <= toStr ? toStr : fromStr;
      dateBounds = {
        gte: getAlgiersDayBounds(orderedFrom).startUtc,
        lte: getAlgiersDayBounds(orderedTo).endUtc,
      };
    }

    const targetBranchId =
      options?.branchId && options.branchId !== "all" ? Number(options.branchId) : undefined;

    const [rawBooks, rawBookVouchers, allBranches, allTrimesters, allTeachers] = await Promise.all([
      prisma.book.findMany({
        include: {
          teacher: { select: { id: true, name: true, phone: true } },
          level: { select: { id: true, name: true } },
          trimester: { select: { id: true, name: true, label: true, status: true } },
          drops: {
            where: {
              ...(dateBounds ? { dropDate: dateBounds } : {}),
              ...(targetBranchId ? { branchId: targetBranchId } : {}),
            },
            include: { branch: { select: { id: true, name: true } } },
            orderBy: { dropDate: "desc" },
          },
          receipts: {
            where: {
              ...(dateBounds ? { receivedAt: dateBounds } : {}),
            },
            include: { student: { select: { id: true, name: true, phone: true, globalNumber: true } } },
            orderBy: { receivedAt: "desc" },
          },
        },
        orderBy: [{ teacher: { name: "asc" } }, { createdAt: "desc" }],
      }),
      prisma.voucher.findMany({
        where: {
          paymentType: "BOOK",
          isVoided: false,
          isRefund: false,
          ...(dateBounds ? { issuedAt: dateBounds } : {}),
          ...(targetBranchId ? { issuingBranchId: targetBranchId } : {}),
        },
        include: {
          student: { select: { id: true, name: true, phone: true, globalNumber: true } },
          class: {
            select: {
              id: true,
              name: true,
              teacherId: true,
              levelId: true,
              formationLevelId: true,
              isFormation: true,
              branchId: true,
              branch: { select: { id: true, name: true } },
            },
          },
          trimester: { select: { id: true, label: true, name: true } },
        },
        orderBy: { issuedAt: "desc" },
      }),
      prisma.branch.findMany({ select: { id: true, name: true }, orderBy: { id: "asc" } }),
      prisma.trimester.findMany({
        select: { id: true, label: true, name: true, status: true },
        orderBy: { startDate: "desc" },
      }),
      prisma.teacher.findMany({ select: { id: true, name: true, phone: true }, orderBy: { name: "asc" } }),
    ]);

    const teacherMap = new Map<string, TeacherBooksFinance>();

    function getOrCreateTeacher(tId: string, tName?: string | null, tPhone?: string | null): TeacherBooksFinance {
      if (!teacherMap.has(tId)) {
        teacherMap.set(tId, {
          teacherId: tId,
          teacherName: tName || "Enseignant inconnu",
          teacherPhone: tPhone || null,
          books: [],
          classesWithoutBook: [],
          totalBooksCount: 0,
          totalStudentsPaid: 0,
          totalCopiesReceived: 0,
          totalCopiesDeposited: 0,
          totalRevenue: 0,
        });
      }
      return teacherMap.get(tId)!;
    }

    // Process each book
    for (const book of rawBooks) {
      const tData = getOrCreateTeacher(book.teacherId, book.teacher?.name, book.teacher?.phone);

      const studentReceiptIds = new Set(book.receipts.map((r) => r.studentId));

      // Match vouchers belonging to this book
      const matchedVouchers = rawBookVouchers.filter((v) => {
        if (!v.class || v.class.teacherId !== book.teacherId) return false;
        if (studentReceiptIds.has(v.studentId)) return true;
        if (book.levelId && v.class.levelId && v.class.levelId === book.levelId) {
          if (!book.trimesterId || !v.trimesterId || book.trimesterId === v.trimesterId) return true;
        }
        if (v.class.levelId === null) {
          // Formation class without standard levelId
          if (!book.trimesterId || !v.trimesterId || book.trimesterId === v.trimesterId) return true;
        }
        return false;
      });

      // Deduplicate paid vouchers per student
      const uniquePaidMap = new Map<string, typeof matchedVouchers[0]>();
      let bookRevenue = 0;
      for (const v of matchedVouchers) {
        bookRevenue += Number(v.amount);
        if (!uniquePaidMap.has(v.studentId)) {
          uniquePaidMap.set(v.studentId, v);
        }
      }

      // Receipts map
      const receiptsMap = new Map<string, typeof book.receipts[0]>();
      for (const r of book.receipts) {
        receiptsMap.set(r.studentId, r);
      }

      // Combine students list
      const combinedStudentIds = new Set([
        ...Array.from(uniquePaidMap.keys()),
        ...Array.from(receiptsMap.keys()),
      ]);

      const studentDetails: BookStudentDetail[] = Array.from(combinedStudentIds).map((sId) => {
        const v = uniquePaidMap.get(sId);
        const r = receiptsMap.get(sId);
        return {
          studentId: sId,
          studentName: v?.student.name || r?.student.name || "Élève",
          studentPhone: v?.student.phone || r?.student.phone || null,
          globalNumber: v?.student.globalNumber || r?.student.globalNumber || 0,
          hasPaid: !!v,
          voucherNumber: v?.number || null,
          voucherAmount: v ? Number(v.amount) : null,
          voucherDate: v?.issuedAt.toISOString() || null,
          hasReceived: !!r,
          receivedAt: r?.receivedAt.toISOString() || null,
          receivedBy: r?.receivedBy || null,
          className: v?.class?.name || null,
          branchName: v?.class?.branch?.name || null,
        };
      });

      studentDetails.sort((a, b) => a.studentName.localeCompare(b.studentName, "ar"));

      const totalDeposited = book.drops.reduce((sum, d) => sum + d.quantity, 0);

      const bookItem: BookItemFinance = {
        id: book.id,
        title: book.title,
        levelId: book.levelId,
        levelName: book.level?.name || "—",
        trimesterId: book.trimesterId,
        trimesterLabel: book.trimester?.label || null,
        trimesterName: book.trimester?.name || null,
        createdAt: book.createdAt.toISOString(),
        studentsPaidCount: uniquePaidMap.size,
        studentsReceivedCount: book.receipts.length,
        totalCopiesDeposited: totalDeposited,
        remainingStock: totalDeposited - book.receipts.length,
        drops: book.drops.map((d) => ({
          id: d.id,
          branchId: d.branchId,
          branchName: d.branch?.name || "—",
          quantity: d.quantity,
          dropDate: d.dropDate.toISOString(),
          recordedBy: d.recordedBy,
        })),
        students: studentDetails,
      };

      tData.books.push(bookItem);
      tData.totalBooksCount += 1;
      tData.totalCopiesDeposited += totalDeposited;
      tData.totalCopiesReceived += book.receipts.length;
      tData.totalRevenue += bookRevenue;
    }

    // Check vouchers for teachers without formal books or classes not yet covered
    for (const v of rawBookVouchers) {
      if (v.class?.teacherId) {
        const teacherMeta = allTeachers.find((item) => item.id === v.class!.teacherId);
        const tData = getOrCreateTeacher(v.class.teacherId, teacherMeta?.name, teacherMeta?.phone);

        const isCovered = tData.books.some((b) =>
          b.students.some((s) => s.studentId === v.studentId && s.voucherNumber === v.number)
        );

        if (!isCovered) {
          let grp = tData.classesWithoutBook.find((g) => g.classId === v.class!.id);
          if (!grp) {
            grp = {
              classId: v.class.id,
              className: v.class.name,
              levelId: v.class.levelId,
              branchName: v.class.branch?.name || "—",
              vouchersCount: 0,
              uniqueStudentsPaidCount: 0,
              students: [],
            };
            tData.classesWithoutBook.push(grp);
          }
          grp.vouchersCount += 1;
          grp.students.push({
            studentId: v.studentId,
            studentName: v.student.name,
            studentPhone: v.student.phone,
            globalNumber: v.student.globalNumber,
            hasPaid: true,
            voucherNumber: v.number,
            voucherAmount: Number(v.amount),
            voucherDate: v.issuedAt.toISOString(),
            hasReceived: false,
            receivedAt: null,
            receivedBy: null,
            className: v.class.name,
            branchName: v.class.branch?.name || null,
          });
          tData.totalRevenue += Number(v.amount);
        }
      }
    }

    // Recalculate unique students paid for each teacher
    for (const t of teacherMap.values()) {
      const allUniqueStudentIds = new Set<string>();
      for (const b of t.books) {
        for (const s of b.students) {
          if (s.hasPaid) allUniqueStudentIds.add(s.studentId);
        }
      }
      for (const g of t.classesWithoutBook) {
        const grpStudentIds = new Set(g.students.map((s) => s.studentId));
        g.uniqueStudentsPaidCount = grpStudentIds.size;
        for (const sId of grpStudentIds) allUniqueStudentIds.add(sId);
      }
      t.totalStudentsPaid = allUniqueStudentIds.size;
    }

    // Filter out zero-activity books/teachers when scoped to a date range or specific branch
    const filteredTeacherList = Array.from(teacherMap.values())
      .map((t) => {
        if (!hasDateRange && !targetBranchId) return t;
        const activeBooks = t.books.filter(
          (b) => b.studentsPaidCount > 0 || b.studentsReceivedCount > 0 || b.totalCopiesDeposited > 0
        );
        if (activeBooks.length === 0 && t.classesWithoutBook.length === 0) return null;
        return {
          ...t,
          books: activeBooks,
          totalBooksCount: activeBooks.length,
        };
      })
      .filter((t): t is TeacherBooksFinance => t !== null);

    const teachers = filteredTeacherList.sort((a, b) =>
      a.teacherName.localeCompare(b.teacherName, "ar")
    );

    // Global counts
    const globalPaidStudentIds = new Set(rawBookVouchers.map((v) => v.studentId));
    const globalTotalRevenue = rawBookVouchers.reduce((s, v) => s + Number(v.amount), 0);
    const globalTotalCopiesDeposited = teachers.reduce((s, t) => s + t.totalCopiesDeposited, 0);
    const globalTotalCopiesReceived = teachers.reduce((s, t) => s + t.totalCopiesReceived, 0);
    const globalTotalBooksCount = teachers.reduce((s, t) => s + t.totalBooksCount, 0);

    return {
      success: true,
      data: {
        totalRevenue: globalTotalRevenue,
        totalTeachersCount: teachers.length,
        totalBooksCount: globalTotalBooksCount,
        totalStudentsPaidCount: globalPaidStudentIds.size,
        totalCopiesReceivedCount: globalTotalCopiesReceived,
        totalCopiesDepositedCount: globalTotalCopiesDeposited,
        teachers,
        allBranches,
        allTrimesters,
      },
    };
  } catch (error: any) {
    console.error("getBooksFinanceOverviewAction error:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de la récupération des détails des manuels scolaires.",
    };
  }
}

// =================================================================
// 6. SECTION-TO-SECTION MONEY TRANSFERS (TRANSFERTS INTER-SECTIONS)
// =================================================================

export interface SectionTransferItem {
  id: number;
  fromSection: string;
  toSection: string;
  amount: number;
  date: string;
  reason: string | null;
  recordedBy: string;
  branchId?: number | null;
  caisseNoireTxId?: number | null;
  createdAt: string;
}

export async function executeSectionTransferAction(data: {
  fromSection: string;
  toSection: string;
  amount: number;
  date?: string | Date;
  reason?: string;
  branchId?: number | null;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / متاح للمالك فقط." };
    }

    const amount = Number(data.amount);
    if (isNaN(amount) || amount <= 0) {
      return { success: false, error: true, message: "Le montant doit être supérieur à 0 / يجب أن يكون المبلغ أكبر من 0." };
    }

    const validSectionIds = new Set<string>(FINANCE_SECTIONS.map((s) => s.id));
    if (!data.fromSection || !data.toSection || !validSectionIds.has(data.fromSection) || !validSectionIds.has(data.toSection)) {
      return { success: false, error: true, message: "Veuillez sélectionner une section source et destination valides." };
    }

    if (data.fromSection === data.toSection) {
      return { success: false, error: true, message: "La source et la destination ne peuvent pas être identiques." };
    }

    const transferDate = parseFinanceActionDate(data.date);
    const fromLabel = FINANCE_SECTIONS.find((s) => s.id === data.fromSection)?.labelFr || data.fromSection;
    const toLabel = FINANCE_SECTIONS.find((s) => s.id === data.toSection)?.labelFr || data.toSection;
    const cleanReason = (data.reason || "").trim();
    const recordedBy = session.userId || "owner";

    const { transfer, createdCaisseNoireTxId } = await prisma.$transaction(async (tx) => {
      let cnTxId: number | null = null;

      // 1. If destination is CAISSE_NOIRE, automatically add a DEPOSIT
      if (data.toSection === "CAISSE_NOIRE") {
        const depositDescription = `[Transfert depuis ${fromLabel}] ${cleanReason}`.trim();
        const cnDeposit = await tx.caisseNoireTransaction.create({
          data: {
            type: "DEPOSIT",
            amount: new Prisma.Decimal(amount),
            description: depositDescription,
            date: transferDate,
            recordedBy,
          },
        });
        cnTxId = cnDeposit.id;
      }

      // 2. If source is CAISSE_NOIRE, automatically add a WITHDRAWAL
      if (data.fromSection === "CAISSE_NOIRE") {
        const withdrawalDescription = `[Transfert vers ${toLabel}] ${cleanReason}`.trim();
        const cnWithdrawal = await tx.caisseNoireTransaction.create({
          data: {
            type: "WITHDRAWAL",
            amount: new Prisma.Decimal(amount),
            description: withdrawalDescription,
            date: transferDate,
            recordedBy,
          },
        });
        cnTxId = cnWithdrawal.id;
      }

      // 3. Record the SectionTransfer entry atomically in the same transaction
      const createdTransfer = await tx.sectionTransfer.create({
        data: {
          fromSection: data.fromSection,
          toSection: data.toSection,
          amount: new Prisma.Decimal(amount),
          date: transferDate,
          reason: cleanReason || null,
          recordedBy,
          branchId: data.branchId ? Number(data.branchId) : null,
          caisseNoireTxId: cnTxId,
        },
      });

      return { transfer: createdTransfer, createdCaisseNoireTxId: cnTxId };
    });

    await revalidateFinancialRoutes({
      branchId: data.branchId ? Number(data.branchId) : null,
    });

    return {
      success: true,
      error: false,
      message: `Transfert de ${amount.toLocaleString("fr-DZ")} DZD effectué avec succès de [${fromLabel}] vers [${toLabel}].`,
      transferId: transfer.id,
      caisseNoireTxId: createdCaisseNoireTxId,
    };
  } catch (error: any) {
    console.error("executeSectionTransferAction error:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de l'exécution du transfert de fonds.",
    };
  }
}

export async function getSectionTransfersAction(filters?: {
  fromSection?: string;
  toSection?: string;
  dateFrom?: string;
  dateTo?: string;
  branchId?: number | "all";
}) {
  try {
    const session = await getAuthSession();
    if (!session.can("view", "finance") || !session.isOwner) {
      return { success: false, error: true, message: "Accès refusé", transfers: [] };
    }

    const where: Prisma.SectionTransferWhereInput = {};
    if (filters?.fromSection && filters.fromSection !== "ALL") {
      where.fromSection = filters.fromSection;
    }
    if (filters?.toSection && filters.toSection !== "ALL") {
      where.toSection = filters.toSection;
    }
    if (filters?.branchId && filters.branchId !== "all") {
      where.branchId = Number(filters.branchId);
    }
    if (filters?.dateFrom || filters?.dateTo) {
      const fromStr = filters.dateFrom || filters.dateTo!;
      const toStr = filters.dateTo || filters.dateFrom!;
      where.date = {
        gte: getAlgiersDayBounds(fromStr <= toStr ? fromStr : toStr).startUtc,
        lte: getAlgiersDayBounds(fromStr <= toStr ? toStr : fromStr).endUtc,
      };
    }

    const rawTransfers = await prisma.sectionTransfer.findMany({
      where,
      orderBy: [{ date: "desc" }, { id: "desc" }],
    });

    const transfers: SectionTransferItem[] = rawTransfers.map((t) => ({
      id: t.id,
      fromSection: t.fromSection,
      toSection: t.toSection,
      amount: Number(t.amount),
      date: t.date.toISOString(),
      reason: t.reason,
      recordedBy: t.recordedBy,
      branchId: t.branchId,
      caisseNoireTxId: t.caisseNoireTxId,
      createdAt: t.createdAt.toISOString(),
    }));

    return { success: true, transfers };
  } catch (error: any) {
    console.error("getSectionTransfersAction error:", error);
    return { success: false, error: true, message: error?.message, transfers: [] };
  }
}

export async function getSectionTransferPoolAction(
  fromSection: string,
  branchId?: number | "all" | null
): Promise<{
  success: boolean;
  error?: boolean;
  sectionId: string;
  grossCollected: number;
  outcomesDeducted: number;
  transfersOut: number;
  transfersIn: number;
  available: number;
  details?: SectionBalanceSummary["details"];
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        sectionId: fromSection,
        grossCollected: 0,
        outcomesDeducted: 0,
        transfersOut: 0,
        transfersIn: 0,
        available: 0,
      };
    }

    // All-Time Cumulative pool per owner decision
    const summary = await getFinanceTreasurySummary({
      branchId: branchId ?? "all",
    });

    const section = summary.sections[fromSection as FinanceSectionId];
    if (!section) {
      return {
        success: false,
        error: true,
        sectionId: fromSection,
        grossCollected: 0,
        outcomesDeducted: 0,
        transfersOut: 0,
        transfersIn: 0,
        available: 0,
      };
    }

    return {
      success: true,
      sectionId: section.id,
      grossCollected: section.grossCollected,
      outcomesDeducted: section.outcomesDeducted,
      transfersOut: section.transfersOut,
      transfersIn: section.transfersIn,
      available: section.netBalance,
      details: section.details,
    };
  } catch (error: any) {
    console.error("getSectionTransferPoolAction error:", error);
    return {
      success: false,
      error: true,
      sectionId: fromSection,
      grossCollected: 0,
      outcomesDeducted: 0,
      transfersOut: 0,
      transfersIn: 0,
      available: 0,
    };
  }
}

export async function getPhotocopyTransferPoolAction(dateFrom?: string, dateTo?: string) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, totalCollected: 0, totalTransferred: 0, available: 0 };
    }

    const summary = await getFinanceTreasurySummary({
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
    });
    const pc = summary.sections.PHOTOCOPY_DEDUCTIONS;

    return {
      success: true,
      totalCollected: pc.grossCollected,
      totalTransferred: pc.transfersOut,
      available: Math.max(0, pc.netBalance),
    };
  } catch (error: any) {
    console.error("getPhotocopyTransferPoolAction error:", error);
    return { success: false, error: true, totalCollected: 0, totalTransferred: 0, available: 0 };
  }
}

export async function deleteSectionTransferAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire." };
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const transfer = await tx.sectionTransfer.findUnique({
        where: { id },
      });

      if (!transfer) {
        return null;
      }

      // If it was linked to CaisseNoireTransaction, delete that atomically to keep balances pure
      if (transfer.caisseNoireTxId) {
        await tx.caisseNoireTransaction.deleteMany({
          where: { id: transfer.caisseNoireTxId },
        });
      }

      await tx.sectionTransfer.delete({
        where: { id },
      });

      return transfer;
    });

    if (!deleted) {
      return { success: false, error: true, message: "Transfert introuvable." };
    }

    await revalidateFinancialRoutes({
      branchId: deleted.branchId ? Number(deleted.branchId) : null,
    });

    return { success: true, error: false, message: "Transfert annulé et supprimé." };
  } catch (error: any) {
    console.error("deleteSectionTransferAction error:", error);
    return { success: false, error: true, message: error?.message || "Erreur lors de la suppression." };
  }
}

// =================================================================
// 7. SELECTIVE TEACHER REPORT DATA FETCHER
// =================================================================

export interface TeacherSelectiveReportData {
  teacher: {
    id: string;
    name: string;
    phone: string | null;
  };
  periodStart: string;
  periodEnd: string;
  regularLessons: {
    groups: Array<{
      className: string;
      branchName?: string;
      payableLessonsCount: number;
      teacherAmount: number;
      schoolAmount: number;
      tuitionGross: number;
    }>;
    totalLessonsCount: number;
    totalTeacherCut: number;
    totalSchoolCut: number;
  };
  formationCourses: {
    groups: Array<{
      className: string;
      branchName?: string;
      payableLessonsCount: number;
      teacherAmount: number;
      schoolAmount: number;
      tuitionGross: number;
    }>;
    totalLessonsCount: number;
    totalTeacherCut: number;
    totalSchoolCut: number;
  };
  booksFinance: {
    books: Array<{
      bookId?: number;
      title: string;
      levelName?: string;
      copiesSold: number;
      totalRevenue: number;
    }>;
    totalCopiesSold: number;
    totalBooksFees: number;
  };
  salaryAdvances: {
    total: number;
    details: Array<{
      amount: number;
      date: string;
      remarque?: string | null;
    }>;
  };
  photocopyDeductions: {
    total: number;
    pages: number;
  };
  bonus: number;
}

export async function getTeacherSelectiveReportDataAction(
  teacherId: string,
  startDateStr: string,
  endDateStr: string
): Promise<{ success: boolean; error?: boolean; message?: string; data?: TeacherSelectiveReportData }> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire." };
    }

    const { calculateTeacherPayroll } = await import("./payroll");
    const startDate = new Date(startDateStr);
    startDate.setUTCHours(0, 0, 0, 0);
    const endDate = new Date(endDateStr);
    endDate.setUTCHours(23, 59, 59, 999);

    const teacher = await prisma.teacher.findUnique({
      where: { id: teacherId },
      select: { id: true, name: true, phone: true },
    });

    if (!teacher) {
      return { success: false, error: true, message: "Enseignant introuvable." };
    }

    // 1. Calculate payroll for normal and formation scopes independently
    const [normalCalc, formationCalc] = await Promise.all([
      calculateTeacherPayroll(teacherId, startDate, endDate, "normal"),
      calculateTeacherPayroll(teacherId, startDate, endDate, "formation"),
    ]);

    const regularGroupItems = (normalCalc?.groupBreakdown || []).map((g) => ({
      className: g.className,
      branchName: g.branchName,
      payableLessonsCount: Number(g.payableLessonsCount || 0),
      teacherAmount: Number(g.amount || 0),
      schoolAmount: Number(g.schoolAmount || 0),
      tuitionGross: Number(g.tuitionGross || 0),
    }));

    const formationGroupItems = (formationCalc?.groupBreakdown || []).map((g) => ({
      className: g.className,
      branchName: g.branchName,
      payableLessonsCount: Number(g.payableLessonsCount || 0),
      teacherAmount: Number(g.amount || 0),
      schoolAmount: Number(g.schoolAmount || 0),
      tuitionGross: Number(g.tuitionGross || 0),
    }));

    const regularLessons = {
      groups: regularGroupItems,
      totalLessonsCount: regularGroupItems.reduce((s, g) => s + g.payableLessonsCount, 0),
      totalTeacherCut: regularGroupItems.reduce((s, g) => s + g.teacherAmount, 0),
      totalSchoolCut: regularGroupItems.reduce((s, g) => s + g.schoolAmount, 0),
    };

    const formationCourses = {
      groups: formationGroupItems,
      totalLessonsCount: formationGroupItems.reduce((s, g) => s + g.payableLessonsCount, 0),
      totalTeacherCut: formationGroupItems.reduce((s, g) => s + g.teacherAmount, 0),
      totalSchoolCut: formationGroupItems.reduce((s, g) => s + g.schoolAmount, 0),
    };

    // 2. Fetch Books fees for this teacher in the selected period
    const rawBookVouchers = await prisma.voucher.findMany({
      where: {
        paymentType: "BOOK",
        isVoided: false,
        issuedAt: { gte: startDate, lte: endDate },
        class: { teacherId: teacher.id },
      },
      include: {
        class: { select: { id: true, name: true, isFormation: true } },
      },
    });

    const teacherBooks = await prisma.book.findMany({
      where: { teacherId: teacher.id },
      include: {
        level: { select: { name: true } },
        receipts: {
          where: { receivedAt: { gte: startDate, lte: endDate } },
        },
      },
    });

    // Group vouchers by class/book
    const bookMap = new Map<string, { title: string; levelName?: string; copiesSold: number; totalRevenue: number }>();

    rawBookVouchers.forEach((v) => {
      const title = v.class?.name ? `Manuel - ${v.class.name}` : "Manuel Scolaire";
      const existing = bookMap.get(title) || { title, levelName: v.class?.isFormation ? "Formation" : "Régulier", copiesSold: 0, totalRevenue: 0 };
      existing.copiesSold += 1;
      existing.totalRevenue += Number(v.amount);
      bookMap.set(title, existing);
    });

    teacherBooks.forEach((b) => {
      if (b.receipts.length > 0 && !bookMap.has(b.title)) {
        bookMap.set(b.title, {
          title: b.title,
          levelName: b.level?.name,
          copiesSold: b.receipts.length,
          totalRevenue: 0,
        });
      }
    });

    const bookItems = Array.from(bookMap.values());
    const totalCopiesSold = bookItems.reduce((s, b) => s + b.copiesSold, 0);
    const totalBooksFees = bookItems.reduce((s, b) => s + b.totalRevenue, 0);

    const booksFinance = {
      books: bookItems,
      totalCopiesSold,
      totalBooksFees,
    };

    // 3. Salary advances
    const rawAdvances = await prisma.salaryAdvance.findMany({
      where: {
        personId: teacher.id,
        date: { gte: startDate, lte: endDate },
      },
      orderBy: { date: "asc" },
    });

    const salaryAdvances = {
      total: rawAdvances.reduce((s, a) => s + Number(a.amount), 0),
      details: rawAdvances.map((a) => ({
        amount: Number(a.amount),
        date: a.date.toISOString(),
        remarque: a.remarque,
      })),
    };

    // 4. Photocopy charges
    const rawPhotocopy = await prisma.photocopyCharge.findMany({
      where: {
        teacherId: teacher.id,
        date: { gte: startDate, lte: endDate },
      },
    });

    const photocopyDeductions = {
      total: rawPhotocopy.reduce((s, p) => s + Number(p.costAmount), 0),
      pages: rawPhotocopy.reduce((s, p) => s + Number(p.pages), 0),
    };

    return {
      success: true,
      data: {
        teacher: {
          id: teacher.id,
          name: teacher.name,
          phone: teacher.phone,
        },
        periodStart: startDate.toISOString(),
        periodEnd: endDate.toISOString(),
        regularLessons,
        formationCourses,
        booksFinance,
        salaryAdvances,
        photocopyDeductions,
        bonus: 0,
      },
    };
  } catch (error: any) {
    console.error("getTeacherSelectiveReportDataAction error:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de la récupération des données de l'enseignant.",
    };
  }
}

// =================================================================
// 7b. SELECTIVE TEACHER PAYSLIP DATA FETCHER (FOR PRINT CONFIG MODAL)
// =================================================================

export interface SelectivePayslipBranchLine {
  branchId: number;
  branchName: string;
  sessionsCount: number;
  freeSessionsCount: number;
  amount: number;
}

export interface SelectivePayslipGroupLine {
  className: string;
  branchName: string;
  courseSessionsCount: number;
  payableLessonsCount: number;
  paidSessionsCount: number;
  revisionLessonsCount?: number;
  revisionAmount?: number;
  freeSessionsCount: number;
  totalSessionsCount: number;
  amount: number;
}

export interface SelectivePayslipSessionItem {
  lessonId: number;
  startsAt: string;
  className: string;
  branchName: string;
  presentCount: number;
  payingCount?: number;
  revisionPayingCount?: number;
  revisionAmount?: number;
  sessionPrice?: number;
  teacherCut?: number;
  lessonAmount: number;
  isFree: boolean;
  isExtra?: boolean;
  isCatchUp?: boolean;
  isTeacherAbsent?: boolean;
  isRetroactive?: boolean;
  retroactiveNote?: string;
  isFormation?: boolean;
}

export interface TeacherSelectivePayslipData {
  payslipId: number;
  status: string;
  periodStart: string;
  periodEnd: string;
  teacher: {
    id: string;
    name: string;
    phone?: string | null;
  };
  regularLessons: {
    grossAmount: number;
    sessionsCount: number;
    paidSessionsCount: number;
    freeSessionsCount: number;
    teacherAbsencesCount: number;
    payableLessonsCount: number;
    retroactiveLessonsCount: number;
    retroactiveAmount: number;
    revisionLessonsCount: number;
    revisionAmount: number;
    groupLines: SelectivePayslipGroupLine[];
    branchLines: SelectivePayslipBranchLine[];
    sessions: SelectivePayslipSessionItem[];
  };
  formationCourses: {
    grossAmount: number;
    sessionsCount: number;
    paidSessionsCount: number;
    freeSessionsCount: number;
    teacherAbsencesCount: number;
    payableLessonsCount: number;
    groupLines: SelectivePayslipGroupLine[];
    branchLines: SelectivePayslipBranchLine[];
    sessions: SelectivePayslipSessionItem[];
  };
  dawaratCourses: {
    grossAmount: number;
    sessionsCount: number;
    paidSessionsCount: number;
    freeSessionsCount: number;
    teacherAbsencesCount: number;
    payableLessonsCount: number;
    groupLines: SelectivePayslipGroupLine[];
    branchLines: SelectivePayslipBranchLine[];
    sessions: SelectivePayslipSessionItem[];
  };
  booksFinance: {
    totalRevenue: number;
    vouchersCount: number;
    branchTotals: Array<{
      branchId: number;
      branchName: string;
      amount: number;
    }>;
    details: Array<{
      voucherId: number;
      bookTitle?: string;
      studentName?: string;
      amount: number;
      date: string;
      branchId?: number;
      branchName?: string;
    }>;
  };
  salaryAdvances: {
    total: number;
    details: Array<{
      id?: number;
      amount: number;
      date: string;
      remarque?: string | null;
    }>;
  };
  photocopyDeductions: {
    total: number;
    pages: number;
    details: Array<{
      id?: number;
      branchName: string;
      pages: number;
      costAmount: number;
      date: string;
    }>;
  };
  bonus: number;
  salaryHistory: Array<{
    year: number;
    month: number;
    monthKey: string;
    label: string;
    shortLabel: string;
    sessionsCount: number;
    grossAmount: number;
    netAmount: number;
    growthRate: number | null;
    growthDelta: number | null;
    isCurrentPeriod?: boolean;
  }>;
}

export async function getTeacherSelectivePayslipDataAction(params: {
  teacherId?: string;
  startDate?: string;
  endDate?: string;
  payslipId?: number;
  initialBonus?: number;
  status?: string;
}): Promise<{
  success: boolean;
  error?: boolean;
  message?: string;
  data?: TeacherSelectivePayslipData;
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.can("manage", "payroll") && !session.can("view", "finance")) {
      return { success: false, error: true, message: "Accès non autorisé." };
    }

    const {
      calculateTeachersPayrollBatch,
      getTeacherThreeMonthSalaryGrowth,
      normalizeDateToEndOfDay,
    } = await import("./payroll");
    const { normalizeDateToStartOfDay } = await import("./ledger");

    let resolvedTeacherId = params.teacherId || "";
    let resolvedStart: Date | null = params.startDate ? normalizeDateToStartOfDay(params.startDate) : null;
    let resolvedEnd: Date | null = params.endDate ? normalizeDateToEndOfDay(params.endDate) : null;
    let resolvedStatus = params.status || "ESTIMATED";
    let resolvedPayslipId = params.payslipId || 0;
    let resolvedBonus = Number(params.initialBonus || 0);
    let savedPayslip: {
      id: number;
      personId: string;
      sessionsCount: number | null;
      grossAmount: any;
      bonus: any;
      advances: any;
      photocopyDeductions: any;
      PayrollRun: { periodStart: Date; periodEnd: Date; status: string };
      PayslipBranchLine: Array<{
        branchId: number;
        sessionsCount: number;
        amount: any;
        Branch: { id: number; name: string };
      }>;
    } | null = null;

    if (params.payslipId && params.payslipId > 0) {
      savedPayslip = await prisma.payslip.findUnique({
        where: { id: params.payslipId },
        include: {
          PayrollRun: { select: { periodStart: true, periodEnd: true, status: true } },
          PayslipBranchLine: {
            include: { Branch: { select: { id: true, name: true } } },
          },
        },
      });
      if (savedPayslip) {
        resolvedTeacherId = savedPayslip.personId;
        resolvedStart = normalizeDateToStartOfDay(savedPayslip.PayrollRun.periodStart);
        resolvedEnd = normalizeDateToEndOfDay(savedPayslip.PayrollRun.periodEnd);
        resolvedStatus = savedPayslip.PayrollRun.status;
        resolvedPayslipId = savedPayslip.id;
        resolvedBonus = Number((savedPayslip as any).bonus || 0);
      }
    }

    if (!resolvedTeacherId || !resolvedStart || !resolvedEnd) {
      return {
        success: false,
        error: true,
        message: "Paramètres de période ou d'enseignant manquants.",
      };
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: resolvedTeacherId },
      select: { id: true, name: true, phone: true },
    });

    if (!teacher) {
      return { success: false, error: true, message: "Enseignant introuvable." };
    }

    const [batchCalcs, salaryHistory] = await Promise.all([
      calculateTeachersPayrollBatch([
        {
          teacherId: teacher.id,
          startDate: resolvedStart,
          endDate: resolvedEnd,
          groupFilter: "normal",
        },
        {
          teacherId: teacher.id,
          startDate: resolvedStart,
          endDate: resolvedEnd,
          groupFilter: "formation",
        },
      ]),
      getTeacherThreeMonthSalaryGrowth({
        teacherId: teacher.id,
        referenceDate: resolvedEnd,
      }),
    ]);

    const normalCalc = batchCalcs[0] ?? null;
    const formationCalc = batchCalcs[1] ?? null;

    const round2 = (n: number) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

    // 1. Books (100% Enseignant — matches payroll engine exactly, excluding formation books & subtracting refunds)
    const rawBookDetails = (normalCalc?.bookRevenueDetails || []).map((b) => ({
      voucherId: b.voucherId,
      bookTitle: b.bookTitle,
      studentName: b.studentName,
      amount: round2(b.amount),
      date: new Date(b.date).toISOString(),
      branchId: b.branchId,
      branchName: b.branchName,
    }));

    const booksByBranchMap = new Map<number, { branchId: number; branchName: string; amount: number }>();
    for (const b of rawBookDetails) {
      const bid = b.branchId ?? 0;
      const existing = booksByBranchMap.get(bid) || {
        branchId: bid,
        branchName: b.branchName || "Siège",
        amount: 0,
      };
      existing.amount = round2(existing.amount + b.amount);
      booksByBranchMap.set(bid, existing);
    }
    const booksBranchTotals = Array.from(booksByBranchMap.values());
    const totalBookRevenue = round2(normalCalc?.bookRevenue || 0);

    // 2. Regular lessons (cleanly separated from book revenue)
    const isFixedMonthly = Boolean(normalCalc?.isFixedMonthly);
    const regularSessions: SelectivePayslipSessionItem[] = (normalCalc?.sessionDetails || []).map((s) => ({
      lessonId: s.lessonId,
      startsAt: new Date(s.startsAt).toISOString(),
      className: s.className,
      branchName: s.branchName,
      presentCount: s.presentCount,
      payingCount: s.payingCount,
      revisionPayingCount: s.revisionPayingCount,
      revisionAmount: s.revisionAmount !== undefined ? round2(s.revisionAmount) : undefined,
      sessionPrice: s.sessionPrice,
      teacherCut: s.teacherCut,
      lessonAmount: round2(s.lessonAmount),
      isFree: s.isFree,
      isExtra: s.isExtra,
      isCatchUp: s.isCatchUp,
      isTeacherAbsent: s.isTeacherAbsent,
      isRetroactive: s.isRetroactive,
      retroactiveNote: s.retroactiveNote,
      isFormation: s.isFormation,
    }));

    const regularGroupLines: SelectivePayslipGroupLine[] = (normalCalc?.groupBreakdown || []).map((g) => ({
      className: g.className,
      branchName: g.branchName,
      courseSessionsCount: g.courseSessionsCount,
      payableLessonsCount: round2(g.payableLessonsCount),
      paidSessionsCount: round2(g.paidSessionsCount ?? g.payableLessonsCount),
      revisionLessonsCount: round2(g.revisionLessonsCount || 0),
      revisionAmount: round2(g.revisionAmount || 0),
      freeSessionsCount: g.freeSessionsCount,
      totalSessionsCount: g.totalSessionsCount,
      amount: round2(g.amount),
    }));

    let regularBranchLines: SelectivePayslipBranchLine[] = (normalCalc?.branchBreakdown || [])
      .map((b) => {
        const bookAmtInBranch = isFixedMonthly ? 0 : (booksByBranchMap.get(b.branchId)?.amount || 0);
        const amount = Math.max(0, round2(Number(b.amount || 0) - bookAmtInBranch));
        return {
          branchId: b.branchId,
          branchName: b.branchName,
          sessionsCount: b.sessionsCount,
          freeSessionsCount: b.freeSessionsCount ?? 0,
          amount,
        };
      })
      .filter((b) => b.sessionsCount > 0 || b.amount > 0);

    let regularGrossAmount = normalCalc
      ? isFixedMonthly
        ? round2(normalCalc.grossAmount)
        : Math.max(0, round2(normalCalc.grossAmount - totalBookRevenue))
      : 0;

    let regularSessionsCount = normalCalc?.totalSessions || 0;
    const regularFreeCount =
      normalCalc?.totalFreeSessions ??
      regularSessions.filter((s) => s.isFree && !s.isTeacherAbsent && !s.isRetroactive).length;
    let regularPaidCount =
      normalCalc?.totalPaidSessions ??
      regularSessions.filter((s) => !s.isFree && !s.isTeacherAbsent && !s.isRetroactive).length;
    const regularAbsencesCount =
      normalCalc?.teacherAbsencesCount ?? regularSessions.filter((s) => s.isTeacherAbsent).length;
    const regularRetroLessons = round2(
      regularSessions
        .filter((s) => s.isRetroactive)
        .reduce((sum, s) => sum + Number(s.payingCount ?? 1), 0)
    );
    const regularRetroAmount = round2(
      regularSessions
        .filter((s) => s.isRetroactive)
        .reduce((sum, s) => sum + Number(s.lessonAmount || 0), 0)
    );
    const regularRevisionLessons = round2(
      normalCalc?.totalRevisionLessons ??
        regularSessions.reduce((sum, s) => sum + Number(s.revisionPayingCount || 0), 0)
    );
    const regularRevisionAmount = round2(
      normalCalc?.totalRevisionAmount ??
        regularSessions.reduce((sum, s) => sum + Number(s.revisionAmount || 0), 0)
    );
    const regularPayableLessons = round2(
      regularGroupLines.reduce((sum, g) => sum + Number(g.payableLessonsCount || 0), 0)
    );

    // 3. Formation courses (Class.isFormation) — cleanly separated from Dawarat (Workshops)
    const formationSessions: SelectivePayslipSessionItem[] = (formationCalc?.sessionDetails || []).map((s) => ({
      lessonId: s.lessonId,
      startsAt: new Date(s.startsAt).toISOString(),
      className: s.className,
      branchName: s.branchName,
      presentCount: s.presentCount,
      payingCount: s.payingCount,
      sessionPrice: s.sessionPrice,
      teacherCut: s.teacherCut,
      lessonAmount: round2(s.lessonAmount),
      isFree: s.isFree,
      isExtra: s.isExtra,
      isCatchUp: s.isCatchUp,
      isTeacherAbsent: s.isTeacherAbsent,
      isRetroactive: s.isRetroactive,
      retroactiveNote: s.retroactiveNote,
      isFormation: s.isFormation ?? true,
    }));

    const formationGroupLines: SelectivePayslipGroupLine[] = (
      formationCalc?.formationGroupBreakdown ??
      (formationCalc?.groupBreakdown || []).filter((g) => !g.isWorkshop)
    ).map((g) => ({
      className: g.className,
      branchName: g.branchName,
      courseSessionsCount: g.courseSessionsCount,
      payableLessonsCount: round2(g.payableLessonsCount),
      paidSessionsCount: round2(g.paidSessionsCount ?? g.payableLessonsCount),
      freeSessionsCount: g.freeSessionsCount,
      totalSessionsCount: g.totalSessionsCount,
      amount: round2(g.amount),
    }));

    const formationBranchLines: SelectivePayslipBranchLine[] = (
      formationCalc?.formationBranchBreakdown || []
    )
      .map((b) => ({
        branchId: b.branchId,
        branchName: b.branchName,
        sessionsCount: b.sessionsCount,
        freeSessionsCount: b.freeSessionsCount ?? 0,
        amount: round2(b.amount),
      }))
      .filter((b) => b.sessionsCount > 0 || b.amount > 0);

    const formationGrossAmount = round2(
      formationGroupLines.reduce((sum, g) => sum + Number(g.amount || 0), 0)
    );
    const formationFreeCount = formationSessions.filter(
      (s) => s.isFree && !s.isTeacherAbsent && !s.isRetroactive
    ).length;
    const formationPaidCount = formationSessions.filter(
      (s) => !s.isFree && !s.isTeacherAbsent && !s.isRetroactive
    ).length;
    const formationSessionsCount = formationFreeCount + formationPaidCount;
    const formationAbsencesCount = formationSessions.filter((s) => s.isTeacherAbsent).length;
    const formationPayableLessons = round2(
      formationGroupLines.reduce((sum, g) => sum + Number(g.payableLessonsCount || 0), 0)
    );

    // 3b. Dawarat / Ateliers (Workshops)
    const dawaratGroupLines: SelectivePayslipGroupLine[] = (
      formationCalc?.workshopGroupBreakdown ??
      (formationCalc?.groupBreakdown || []).filter((g) => g.isWorkshop)
    ).map((g) => ({
      className: g.className,
      branchName: g.branchName,
      courseSessionsCount: g.courseSessionsCount,
      payableLessonsCount: round2(g.payableLessonsCount),
      paidSessionsCount: round2(g.paidSessionsCount ?? g.payableLessonsCount),
      freeSessionsCount: g.freeSessionsCount,
      totalSessionsCount: g.totalSessionsCount,
      amount: round2(g.amount),
    }));

    const dawaratBranchLines: SelectivePayslipBranchLine[] = (
      formationCalc?.workshopBranchBreakdown || []
    )
      .map((b) => ({
        branchId: b.branchId,
        branchName: b.branchName,
        sessionsCount: b.sessionsCount,
        freeSessionsCount: 0,
        amount: round2(b.amount),
      }))
      .filter((b) => b.sessionsCount > 0 || b.amount > 0);

    const dawaratGrossAmount = round2(
      dawaratGroupLines.reduce((sum, g) => sum + Number(g.amount || 0), 0)
    );
    const dawaratSessionsCount = dawaratGroupLines.reduce(
      (sum, g) => sum + Number(g.courseSessionsCount || 0),
      0
    );
    const dawaratPaidCount = dawaratSessionsCount;
    const dawaratFreeCount = 0;
    const dawaratAbsencesCount = 0;
    const dawaratPayableLessons = round2(
      dawaratGroupLines.reduce((sum, g) => sum + Number(g.payableLessonsCount || 0), 0)
    );

    // Fallback for legacy saved payslips with no live calculated lines
    if (
      savedPayslip &&
      regularBranchLines.length === 0 &&
      formationBranchLines.length === 0 &&
      dawaratBranchLines.length === 0 &&
      regularGrossAmount === 0 &&
      formationGrossAmount === 0 &&
      dawaratGrossAmount === 0 &&
      totalBookRevenue === 0 &&
      (Number(savedPayslip.grossAmount || 0) > 0 || savedPayslip.PayslipBranchLine.length > 0)
    ) {
      regularGrossAmount = round2(Number(savedPayslip.grossAmount || 0));
      regularSessionsCount = savedPayslip.sessionsCount || 0;
      regularPaidCount = regularSessionsCount;
      regularBranchLines = savedPayslip.PayslipBranchLine.map((bl) => ({
        branchId: bl.branchId,
        branchName: bl.Branch?.name || `Siège #${bl.branchId}`,
        sessionsCount: bl.sessionsCount,
        freeSessionsCount: 0,
        amount: round2(Number(bl.amount || 0)),
      }));
    }

    // 4. Salary advances (deduped)
    const rawAdvances = normalCalc?.salaryAdvanceDetails || formationCalc?.salaryAdvanceDetails || [];
    const advanceDetails = rawAdvances.map((a) => ({
      id: a.id,
      amount: round2(a.amount),
      date: new Date(a.date).toISOString(),
      remarque: a.remarque || null,
    }));
    const advancesTotal = round2(advanceDetails.reduce((s, a) => s + a.amount, 0));

    // 5. Photocopy deductions (union of normal + formation charges, deduped by id)
    const photocopyMap = new Map<
      number,
      { id: number; branchName: string; pages: number; costAmount: number; date: string }
    >();
    for (const calc of [normalCalc, formationCalc]) {
      for (const pc of calc?.photocopyChargeDetails || []) {
        if (!photocopyMap.has(pc.id)) {
          photocopyMap.set(pc.id, {
            id: pc.id,
            branchName: pc.branchName,
            pages: pc.pages,
            costAmount: round2(pc.costAmount),
            date: new Date(pc.date).toISOString(),
          });
        }
      }
    }
    const photocopyDetails = Array.from(photocopyMap.values()).sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    const photocopyTotal = round2(photocopyDetails.reduce((s, p) => s + p.costAmount, 0));
    const photocopyPages = photocopyDetails.reduce((s, p) => s + Number(p.pages || 0), 0);

    return {
      success: true,
      error: false,
      data: {
        payslipId: resolvedPayslipId,
        status: resolvedStatus,
        periodStart: resolvedStart.toISOString(),
        periodEnd: resolvedEnd.toISOString(),
        teacher: {
          id: teacher.id,
          name: teacher.name,
          phone: teacher.phone,
        },
        regularLessons: {
          grossAmount: regularGrossAmount,
          sessionsCount: regularSessionsCount,
          paidSessionsCount: regularPaidCount,
          freeSessionsCount: regularFreeCount,
          teacherAbsencesCount: regularAbsencesCount,
          payableLessonsCount: regularPayableLessons,
          retroactiveLessonsCount: regularRetroLessons,
          retroactiveAmount: regularRetroAmount,
          revisionLessonsCount: regularRevisionLessons,
          revisionAmount: regularRevisionAmount,
          groupLines: regularGroupLines,
          branchLines: regularBranchLines,
          sessions: regularSessions,
        },
        formationCourses: {
          grossAmount: formationGrossAmount,
          sessionsCount: formationSessionsCount,
          paidSessionsCount: formationPaidCount,
          freeSessionsCount: formationFreeCount,
          teacherAbsencesCount: formationAbsencesCount,
          payableLessonsCount: formationPayableLessons,
          groupLines: formationGroupLines,
          branchLines: formationBranchLines,
          sessions: formationSessions,
        },
        dawaratCourses: {
          grossAmount: dawaratGrossAmount,
          sessionsCount: dawaratSessionsCount,
          paidSessionsCount: dawaratPaidCount,
          freeSessionsCount: dawaratFreeCount,
          teacherAbsencesCount: dawaratAbsencesCount,
          payableLessonsCount: dawaratPayableLessons,
          groupLines: dawaratGroupLines,
          branchLines: dawaratBranchLines,
          sessions: [],
        },
        booksFinance: {
          totalRevenue: totalBookRevenue,
          vouchersCount: rawBookDetails.length,
          branchTotals: booksBranchTotals,
          details: rawBookDetails,
        },
        salaryAdvances: {
          total: advancesTotal,
          details: advanceDetails,
        },
        photocopyDeductions: {
          total: photocopyTotal,
          pages: photocopyPages,
          details: photocopyDetails,
        },
        bonus: round2(resolvedBonus),
        salaryHistory,
      },
    };
  } catch (error: any) {
    console.error("getTeacherSelectivePayslipDataAction error:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de la préparation des options du bulletin de paie.",
    };
  }
}

// =================================================================
// 8. GLOBAL FINANCIAL REPORT DATA FETCHER (FOR THE 5 SELECTIVE STREAMS)
// =================================================================

export interface GlobalFinanceReportData {
  periodStart: string;
  periodEnd: string;
  dateFrom: string;
  dateTo: string;
  branchName: string;
  generatedAt: string;
  formationIncomes: {
    collected: number;
    refundsDeducted: number;
    transfersOut: number;
    transfersIn: number;
    total: number; // Net after transfers
    vouchersCount: number;
    items: Array<{
      title: string;
      type: "CLASS" | "WORKSHOP";
      branchName?: string;
      studentsCount: number;
      totalAmount: number;
    }>;
  };
  inscriptionFees: {
    collected: number;
    refundsDeducted: number;
    outcomesDeducted: number;
    transfersOut: number;
    transfersIn: number;
    total: number; // Net after outcomes & transfers
    vouchersCount: number;
    byBranch: Array<{
      branchName: string;
      count: number;
      amount: number;
    }>;
  };
  caisseNoire: {
    initialBalance: number;
    totalDeposited: number;
    totalWithdrawn: number;
    transfersIn: number;
    transfersOut: number;
    netChange: number;
    endingBalance: number; // Cumulative balance as of dateTo (initialBalance + periodDeposits - periodWithdrawals)
    transactions: Array<{
      id: number;
      date: string;
      type: string;
      amount: number;
      description: string;
      recordedBy: string;
    }>;
  };
  photocopyDeductions: {
    collected: number; // Confirmed recovered from paid teacher payslips
    chargedAmount: number; // Raw PhotocopyCharge incurred in period
    transfersOut: number;
    transfersIn: number;
    totalAmount: number; // Net after transfers
    totalPages: number;
    teachersCount: number;
    teachers: Array<{
      teacherName: string;
      pages: number;
      amount: number;
    }>;
  };
  formationBooks: {
    collected: number;
    refundsDeducted: number;
    transfersOut: number;
    transfersIn: number;
    totalAmount: number; // Net after transfers
    totalCopies: number;
    formationTotalAmount: number;
    formationTotalCopies: number;
    regularTotalAmount: number;
    regularTotalCopies: number;
    formationItems: Array<{
      title: string;
      branchName?: string;
      copies: number;
      amount: number;
      isFormation: boolean;
    }>;
    regularItems: Array<{
      title: string;
      branchName?: string;
      copies: number;
      amount: number;
      isFormation: boolean;
    }>;
    items: Array<{
      title: string;
      branchName?: string;
      copies: number;
      amount: number;
      isFormation?: boolean;
    }>;
  };
  sectionTransfers: SectionTransferItem[];
}

export async function getGlobalFinanceReportDataAction(options: {
  dateFrom: string;
  dateTo: string;
  branchId?: number | "all";
}): Promise<{ success: boolean; error?: boolean; message?: string; data?: GlobalFinanceReportData }> {
  try {
    const session = await getAuthSession();
    if (!session.can("view", "finance") || !session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire." };
    }

    const rawFrom = options.dateFrom || options.dateTo;
    const rawTo = options.dateTo || options.dateFrom;
    const orderedFrom = rawFrom && rawTo && rawFrom > rawTo ? rawTo : rawFrom;
    const orderedTo = rawFrom && rawTo && rawFrom > rawTo ? rawFrom : rawTo;

    // Africa/Algiers business day query bounds
    const startDate = orderedFrom ? getAlgiersDayBounds(orderedFrom).startUtc : new Date(0);
    const endDate = orderedTo ? getAlgiersDayBounds(orderedTo).endUtc : new Date();

    const isAllBranches = !options.branchId || options.branchId === "all";
    const branchFilterNum = isAllBranches ? null : Number(options.branchId);

    // Unified cashbox attribution by issuingBranchId (matches DailyLedger & Revenue Dashboard)
    const issuingBranchFilter = isAllBranches ? {} : { issuingBranchId: branchFilterNum! };
    const branchIdFilter = isAllBranches ? {} : { branchId: branchFilterNum! };

    const [
      allBranchesList,
      treasurySummary,
      formationVouchers,
      inscriptionVouchers,
      periodCnTxs,
      rawPhotocopyCharges,
      bookVouchers,
      periodTransfers,
    ] = await Promise.all([
      prisma.branch.findMany({
        select: { id: true, name: true },
        orderBy: { id: "asc" },
      }),
      getFinanceTreasurySummary({
        dateFrom: orderedFrom,
        dateTo: orderedTo,
        branchId: isAllBranches ? "all" : branchFilterNum!,
      }),
      // 1. FORMATION INCOMES (strictly excluding INSCRIPTION & BOOK, including REFUNDED vouchers so refunds subtract once)
      prisma.voucher.findMany({
        where: {
          isRefund: false,
          amount: { gt: 0 },
          paymentType: { notIn: ["INSCRIPTION", "BOOK"] },
          issuedAt: { gte: startDate, lte: endDate },
          ...issuingBranchFilter,
          AND: [
            { OR: [{ isVoided: false }, { status: "REFUNDED" }] },
            {
              OR: [
                { class: { isFormation: true } },
                { workshopId: { not: null } },
                { paymentType: { in: ["WORKSHOP", "FORMATION"] } },
              ],
            },
          ],
        },
        include: {
          class: { include: { branch: { select: { name: true } } } },
          workshop: { include: { Branch: { select: { name: true } } } },
        },
      }),
      // 2. INSCRIPTION FEES
      prisma.voucher.findMany({
        where: {
          paymentType: "INSCRIPTION",
          isRefund: false,
          amount: { gt: 0 },
          OR: [{ isVoided: false }, { status: "REFUNDED" }],
          issuedAt: { gte: startDate, lte: endDate },
          ...issuingBranchFilter,
        },
        include: {
          class: { include: { branch: { select: { name: true } } } },
        },
      }),
      // 3. CAISSE NOIRE (period transactions; running balance computed via treasurySummary)
      prisma.caisseNoireTransaction.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
        },
        orderBy: [{ date: "asc" }, { id: "asc" }],
      }),
      // 4. PHOTOCOPY DEDUCTIONS
      prisma.photocopyCharge.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
          ...branchIdFilter,
        },
        include: {
          Teacher: { select: { id: true, name: true } },
        },
      }),
      // 5. ALL BOOKS (split into Formation vs Regular)
      prisma.voucher.findMany({
        where: {
          paymentType: "BOOK",
          isRefund: false,
          amount: { gt: 0 },
          OR: [{ isVoided: false }, { status: "REFUNDED" }],
          issuedAt: { gte: startDate, lte: endDate },
          ...issuingBranchFilter,
        },
        include: {
          class: {
            select: {
              name: true,
              isFormation: true,
              branch: { select: { name: true } },
            },
          },
        },
      }),
      // 6. Period Section Transfers for audit transparency
      prisma.sectionTransfer.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
          ...branchIdFilter,
        },
        orderBy: [{ date: "desc" }, { id: "desc" }],
      }),
    ]);

    const branchNameMap = new Map<number, string>(allBranchesList.map((b) => [b.id, b.name]));

    let branchName = "Toutes les branches (Siège consolidé)";
    if (!isAllBranches && branchFilterNum) {
      branchName = branchNameMap.get(branchFilterNum) || `Branche #${branchFilterNum}`;
    }

    // 1. FORMATION INCOMES aggregation
    const formationMap = new Map<
      string,
      { title: string; type: "CLASS" | "WORKSHOP"; branchName?: string; studentsCount: number; totalAmount: number }
    >();
    formationVouchers.forEach((v) => {
      const amt = Number(v.amount || 0);
      if (amt <= 0) return;
      const isW = Boolean(v.workshopId);
      const title = isW
        ? v.workshop?.title || `Atelier #${v.workshopId}`
        : v.class?.name || `Formation #${v.classId}`;
      const bName =
        (isW ? v.workshop?.Branch?.name : v.class?.branch?.name) ||
        branchNameMap.get(v.issuingBranchId);
      const key = `${isW ? "W" : "C"}-${title}-${bName || ""}`;

      const existing = formationMap.get(key) || {
        title,
        type: isW ? "WORKSHOP" : "CLASS",
        branchName: bName,
        studentsCount: 0,
        totalAmount: 0,
      };
      existing.studentsCount += 1;
      existing.totalAmount += amt;
      formationMap.set(key, existing);
    });

    const formationSec = treasurySummary.sections.FORMATION_INCOMES;
    const formationIncomes = {
      collected: formationSec.grossCollected,
      refundsDeducted: formationSec.details?.refundsDeducted || 0,
      transfersOut: formationSec.transfersOut,
      transfersIn: formationSec.transfersIn,
      total: formationSec.netBalance,
      vouchersCount: formationVouchers.length,
      items: Array.from(formationMap.values()).sort((a, b) => b.totalAmount - a.totalAmount),
    };

    // 2. INSCRIPTION FEES aggregation (attributed to issuingBranchId)
    const inscriptionBranchMap = new Map<string, { branchName: string; count: number; amount: number }>();
    inscriptionVouchers.forEach((v) => {
      const amt = Number(v.amount || 0);
      const bName =
        branchNameMap.get(v.issuingBranchId) ||
        v.class?.branch?.name ||
        `Branche #${v.issuingBranchId}`;
      const existing = inscriptionBranchMap.get(bName) || { branchName: bName, count: 0, amount: 0 };
      existing.count += 1;
      existing.amount += amt;
      inscriptionBranchMap.set(bName, existing);
    });

    const inscSec = treasurySummary.sections.INSCRIPTION_FEES;
    const inscriptionFees = {
      collected: inscSec.grossCollected,
      refundsDeducted: inscSec.details?.refundsDeducted || 0,
      outcomesDeducted: inscSec.outcomesDeducted,
      transfersOut: inscSec.transfersOut,
      transfersIn: inscSec.transfersIn,
      total: inscSec.netBalance,
      vouchersCount: inscriptionVouchers.length,
      byBranch: Array.from(inscriptionBranchMap.values()),
    };

    // 3. CAISSE NOIRE (cumulative running balance as of dateTo + period movements)
    const cnSec = treasurySummary.sections.CAISSE_NOIRE;
    const caisseNoire = {
      initialBalance: treasurySummary.caisseNoire.openingBalance,
      totalDeposited: treasurySummary.caisseNoire.totalDeposited,
      totalWithdrawn: treasurySummary.caisseNoire.totalWithdrawn,
      transfersIn: cnSec.transfersIn,
      transfersOut: cnSec.transfersOut,
      netChange: treasurySummary.caisseNoire.periodNet,
      endingBalance: treasurySummary.caisseNoire.endingBalance,
      transactions: periodCnTxs.map((t) => ({
        id: t.id,
        date: t.date.toISOString(),
        type: t.type,
        amount: Number(t.amount),
        description: t.description,
        recordedBy: t.recordedBy,
      })),
    };

    // 4. PHOTOCOPY DEDUCTIONS
    const photocopyTeacherMap = new Map<string, { teacherName: string; pages: number; amount: number }>();
    let totalPhotocopyPages = 0;

    rawPhotocopyCharges.forEach((pc) => {
      const amt = Number(pc.costAmount || 0);
      const pages = Number(pc.pages || 0);
      totalPhotocopyPages += pages;
      const tName = pc.Teacher?.name || `Enseignant #${pc.teacherId}`;

      const existing = photocopyTeacherMap.get(tName) || { teacherName: tName, pages: 0, amount: 0 };
      existing.pages += pages;
      existing.amount += amt;
      photocopyTeacherMap.set(tName, existing);
    });

    const pcSec = treasurySummary.sections.PHOTOCOPY_DEDUCTIONS;
    const photocopyDeductions = {
      collected: pcSec.grossCollected,
      chargedAmount: pcSec.details?.pendingPhotocopyCharges || 0,
      transfersOut: pcSec.transfersOut,
      transfersIn: pcSec.transfersIn,
      totalAmount: pcSec.netBalance,
      totalPages: totalPhotocopyPages,
      teachersCount: photocopyTeacherMap.size,
      teachers: Array.from(photocopyTeacherMap.values()).sort((a, b) => b.amount - a.amount),
    };

    // 5. ALL BOOKS (split Formation vs Regular)
    const formationBooksMap = new Map<
      string,
      { title: string; branchName?: string; copies: number; amount: number; isFormation: boolean }
    >();
    const regularBooksMap = new Map<
      string,
      { title: string; branchName?: string; copies: number; amount: number; isFormation: boolean }
    >();
    let formationTotalAmount = 0;
    let formationTotalCopies = 0;
    let regularTotalAmount = 0;
    let regularTotalCopies = 0;

    bookVouchers.forEach((bv) => {
      const amt = Number(bv.amount || 0);
      const isForm = Boolean(bv.class?.isFormation);
      const title = bv.class?.name
        ? `Livre - ${bv.class.name}`
        : isForm
          ? "Manuel de Formation"
          : "Manuel Scolaire";
      const bName = branchNameMap.get(bv.issuingBranchId) || bv.class?.branch?.name;
      const key = `${isForm ? "F" : "R"}-${title}-${bName || ""}`;

      if (isForm) {
        formationTotalAmount += amt;
        formationTotalCopies += 1;
        const existing = formationBooksMap.get(key) || {
          title,
          branchName: bName,
          copies: 0,
          amount: 0,
          isFormation: true,
        };
        existing.copies += 1;
        existing.amount += amt;
        formationBooksMap.set(key, existing);
      } else {
        regularTotalAmount += amt;
        regularTotalCopies += 1;
        const existing = regularBooksMap.get(key) || {
          title,
          branchName: bName,
          copies: 0,
          amount: 0,
          isFormation: false,
        };
        existing.copies += 1;
        existing.amount += amt;
        regularBooksMap.set(key, existing);
      }
    });

    const formationItems = Array.from(formationBooksMap.values()).sort((a, b) => b.amount - a.amount);
    const regularItems = Array.from(regularBooksMap.values()).sort((a, b) => b.amount - a.amount);
    const booksSec = treasurySummary.sections.FORMATION_BOOKS;

    const formationBooks = {
      collected: booksSec.grossCollected,
      refundsDeducted: booksSec.details?.refundsDeducted || 0,
      transfersOut: booksSec.transfersOut,
      transfersIn: booksSec.transfersIn,
      totalAmount: booksSec.netBalance,
      totalCopies: formationTotalCopies + regularTotalCopies,
      formationTotalAmount,
      formationTotalCopies,
      regularTotalAmount,
      regularTotalCopies,
      formationItems,
      regularItems,
      items: [...formationItems, ...regularItems],
    };

    const sectionTransfers: SectionTransferItem[] = periodTransfers.map((t) => ({
      id: t.id,
      fromSection: t.fromSection,
      toSection: t.toSection,
      amount: Number(t.amount),
      date: t.date.toISOString(),
      reason: t.reason,
      recordedBy: t.recordedBy,
      branchId: t.branchId,
      caisseNoireTxId: t.caisseNoireTxId,
      createdAt: t.createdAt.toISOString(),
    }));

    return {
      success: true,
      data: {
        periodStart: startDate.toISOString(),
        periodEnd: endDate.toISOString(),
        dateFrom: orderedFrom,
        dateTo: orderedTo,
        branchName,
        generatedAt: new Date().toISOString(),
        formationIncomes,
        inscriptionFees,
        caisseNoire,
        photocopyDeductions,
        formationBooks,
        sectionTransfers,
      },
    };
  } catch (error: any) {
    console.error("getGlobalFinanceReportDataAction error:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de la génération des données du rapport financier global.",
    };
  }
}
