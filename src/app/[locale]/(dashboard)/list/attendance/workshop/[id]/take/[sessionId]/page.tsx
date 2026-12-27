import prisma from "@/lib/prisma";
import { notFound } from "next/navigation";
import { getAuthSession } from "@/lib/auth";
import { canUserAccessBranch } from "@/lib/settings";
import { serializeForClient } from "@/lib/utils";
import BackButton from "@/components/BackButton";
import WorkshopAttendanceRoster from "@/components/forms/WorkshopAttendanceRoster";
import { Card, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { getTranslations, getLocale } from "next-intl/server";

export default async function TakeWorkshopAttendancePage(props: {
  params: Promise<{ id: string; sessionId: string }>;
  searchParams: Promise<{ search?: string }>;
}) {
  const [params, searchParams] = await Promise.all([
    props.params,
    props.searchParams,
  ]);
  const session = await getAuthSession();
  const t = await getTranslations("workshops");
  const locale = await getLocale();

  const workshopId = parseInt(params.id, 10);
  const sessionId = parseInt(params.sessionId, 10);
  if (isNaN(workshopId) || isNaN(sessionId)) {
    notFound();
  }

  const workshopHeader = await prisma.workshop.findUnique({
    where: { id: workshopId },
    select: { id: true, title: true, branchId: true },
  });

  if (!workshopHeader) {
    notFound();
  }

  const canAccessAttendance =
    session.isOwner ||
    (session.isOwnerOrAdmin &&
      canUserAccessBranch(
        session.rawRole,
        session.branchIds,
        workshopHeader.branchId
      ));

  if (!canAccessAttendance) {
    return (
      <Card className="p-8 text-center max-w-md mx-auto my-8 border-border shadow-xs font-sans">
        <div className="flex flex-col items-center gap-3">
          <Badge variant="danger" size="md" withDot>
            {locale === "ar" ? "وصول غير مصرح" : "Accès non autorisé"}
          </Badge>
          <p className="text-table-body text-gray-800 font-medium">
            {locale === "ar"
              ? "لا يمكنك تسجيل الحضور لحصة دورة تابعة لفرع آخر."
              : "Vous ne pouvez pas enregistrer les présences pour une séance d'atelier d'un autre siège."}
          </p>
          <div className="mt-2">
            <BackButton />
          </div>
        </div>
      </Card>
    );
  }

  const [workshop, workshopVouchers] = await Promise.all([
    prisma.workshop.findUnique({
      where: { id: workshopId },
      include: {
        Branch: { select: { id: true, name: true } },
        teacher: { select: { id: true, name: true } },
        sessions: {
          include: {
            attendances: true,
          },
          orderBy: { startsAt: "asc" },
        },
        participants: {
          where: {
            status: { notIn: ["SUSPENDED", "REFUNDED", "INACTIVE"] },
          },
          include: {
            Student: {
              select: {
                id: true,
                name: true,
                phone: true,
                globalNumber: true,
                parentPhoneNumbers: { select: { phone: true } },
              },
            },
          },
          orderBy: [{ chairNumber: "asc" }, { id: "asc" }],
        },
      },
    }),
    prisma.voucher.findMany({
      where: {
        workshopId,
        paymentType: "WORKSHOP",
      },
      include: {
        refunds: true,
        series: {
          include: {
            issuingBranch: { select: { id: true, name: true } },
            targetBranch: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { issuedAt: "desc" },
    }),
  ]);

  if (!workshop) {
    notFound();
  }

  const targetSessionIndex = workshop.sessions.findIndex(
    (s) => s.id === sessionId
  );
  if (targetSessionIndex === -1) {
    notFound();
  }
  const targetSession = workshop.sessions[targetSessionIndex];

  const vouchersByStudent = new Map<string, typeof workshopVouchers>();
  for (const v of workshopVouchers) {
    const list = vouchersByStudent.get(v.studentId) || [];
    list.push(v);
    vouchersByStudent.set(v.studentId, list);
  }

  const processedParticipants = [];
  for (const p of workshop.participants) {
    const studentVouchers = vouchersByStudent.get(p.studentId) || [];

    // Derive authoritative cash totals from vouchers when present (matching WorkshopDetailsPage)
    let computedTotalPaid = Number(p.totalPaid || 0);
    let computedTotalRefunded = Number(p.totalRefunded || 0);
    if (studentVouchers.length > 0) {
      let vPaid = 0;
      let vRefunded = 0;
      for (const v of studentVouchers) {
        if (v.isRefund) {
          if (!v.isVoided) vRefunded += Number(v.amount || 0);
        } else if (!v.isVoided || v.status === "REFUNDED") {
          vPaid += Number(v.amount || 0);
        }
      }
      computedTotalPaid = vPaid;
      computedTotalRefunded = vRefunded;
    }

    const ccpPaid = p.isCcpPaid ? Math.max(0, Number(p.ccpPaidAmount || 0)) : 0;
    const netPaid = Math.max(0, computedTotalPaid - computedTotalRefunded) + ccpPaid;
    const isRefunded =
      p.status === "REFUNDED" || (computedTotalRefunded > 0 && netPaid <= 0);
    const isInactiveOrSuspended =
      p.status === "SUSPENDED" || p.status === "INACTIVE";
    if (isRefunded || isInactiveOrSuspended) continue;

    const voucherPayments = studentVouchers.map((v) => ({
      id: v.id,
      number: v.number,
      amount: Number(v.amount),
      date: v.issuedAt,
      isVoided: v.isVoided,
      isPartial: v.isPartial,
      isRefund: v.isRefund,
      status: v.status,
      refundForVoucherId: v.refundForVoucherId,
      remainingBalance:
        v.remainingBalance !== null && v.remainingBalance !== undefined
          ? Number(v.remainingBalance)
          : undefined,
      issuingBranchId: v.issuingBranchId,
      targetBranchId: v.targetBranchId,
      paymentType: v.paymentType || "WORKSHOP",
      isFallback: false,
      series: v.series
        ? {
            id: v.series.id,
            issuingBranch: v.series.issuingBranch
              ? { name: v.series.issuingBranch.name }
              : null,
            targetBranch: v.series.targetBranch
              ? { name: v.series.targetBranch.name }
              : null,
          }
        : null,
      refunds: v.refunds.map((r) => ({ id: r.id, amount: Number(r.amount) })),
    }));

    processedParticipants.push({
      id: p.id,
      workshopId: workshop.id,
      studentId: p.studentId,
      globalNumber: p.Student?.globalNumber ?? null,
      chairNumber: p.chairNumber ?? null,
      gender: p.gender || "MALE",
      name: p.Student?.name || `${t("student")} #${p.id}`,
      phone: p.Student?.phone || null,
      parentPhones: (p.Student?.parentPhoneNumbers || []).map((pp) => pp.phone),
      status: p.status,
      totalPaid: computedTotalPaid,
      totalRefunded: computedTotalRefunded,
      isCcpPaid: Boolean(p.isCcpPaid),
      ccpPaidAmount: Number(p.ccpPaidAmount || 0),
      ccpPaidAt: p.ccpPaidAt ? p.ccpPaidAt.toISOString() : null,
      payments: voucherPayments,
    });
  }

  const canRegisterParticipant =
    session.isOwner ||
    session.isOwnerOrAdmin ||
    session.can("create", "workshops");
  const canRecordPayment = canRegisterParticipant;

  const workshopHeaderData = {
    id: workshop.id,
    title: workshop.title,
    totalPrice: Number(workshop.totalPrice || 0),
    branchId: workshop.branchId,
    branchName: workshop.Branch?.name ?? null,
    teacherName:
      workshop.teacher?.name || workshop.guestTeacher || t("unspecified"),
  };

  const sessionData = {
    id: targetSession.id,
    startsAt: targetSession.startsAt,
    endsAt: targetSession.endsAt,
    sessionNumber: targetSessionIndex + 1,
  };

  const existingRecords = targetSession.attendances.map((a) => ({
    id: a.id,
    sessionId: a.sessionId,
    studentId: a.studentId,
    status: a.status,
  }));

  return (
    <Card className="flex-1 w-full border-border/80 shadow-xs">
      <CardContent className="p-4 sm:p-5 md:p-6">
        <BackButton />
        <WorkshopAttendanceRoster
          workshop={serializeForClient(workshopHeaderData) as any}
          session={serializeForClient(sessionData) as any}
          participants={serializeForClient(processedParticipants) as any}
          existingRecords={serializeForClient(existingRecords) as any}
          initialSearch={searchParams.search || ""}
          canRegisterParticipant={canRegisterParticipant}
          canRecordPayment={canRecordPayment}
        />
      </CardContent>
    </Card>
  );
}
