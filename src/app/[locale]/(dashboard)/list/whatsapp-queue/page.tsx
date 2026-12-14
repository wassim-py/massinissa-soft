import React from "react";
import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/auth";
import { canSessionLinkWhatsApp } from "@/lib/whatsappUtils";
import { getAlgiersTodayDateString } from "@/lib/algiersDate";
import WhatsAppQueueClient from "@/components/whatsapp/WhatsAppQueueClient";

export const metadata = {
  title: "WhatsApp Outbox | Massinissa School",
};

export default async function WhatsAppQueuePage() {
  const session = await getAuthSession();

  const [branches, waConfig, canLinkWhatsApp, rawClasses] = await Promise.all([
    prisma.branch.findMany({
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    }),
    prisma.whatsAppConfig.findUnique({
      where: { id: "GLOBAL" },
      select: { mode: true },
    }),
    canSessionLinkWhatsApp(session),
    prisma.class.findMany({
      where: {
        isCompleted: false,
        ...(!session.isOwner && session.branchIds.length > 0
          ? { branchId: { in: session.branchIds } }
          : {}),
      },
      select: {
        id: true,
        name: true,
        branchId: true,
        teacher: { select: { name: true } },
      },
      orderBy: [{ name: "asc" }],
    }),
  ]);

  const classes = rawClasses.map((c) => ({
    id: c.id,
    name: c.name,
    branchId: c.branchId,
    teacherName: c.teacher?.name || null,
  }));

  return (
    <div className="p-4 sm:p-6 w-full">
      <WhatsAppQueueClient
        branches={branches}
        classes={classes}
        initialDate={getAlgiersTodayDateString()}
        isOwner={session.isOwner}
        userBranchIds={session.branchIds}
        currentMode={waConfig?.mode || "OFF"}
        canLinkWhatsApp={canLinkWhatsApp}
      />
    </div>
  );
}
