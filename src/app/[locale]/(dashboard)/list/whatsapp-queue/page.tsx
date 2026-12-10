import React from "react";
import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/auth";
import WhatsAppQueueClient from "@/components/whatsapp/WhatsAppQueueClient";

export const metadata = {
  title: "WhatsApp Outbox | Massinissa School",
};

export default async function WhatsAppQueuePage() {
  const session = await getAuthSession();

  const [branches, waConfig] = await Promise.all([
    prisma.branch.findMany({
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    }),
    prisma.whatsAppConfig.findUnique({
      where: { id: "GLOBAL" },
      select: { mode: true },
    }),
  ]);

  return (
    <div className="p-4 sm:p-6 w-full">
      <WhatsAppQueueClient
        branches={branches}
        isOwner={session.isOwner}
        userBranchIds={session.branchIds}
        currentMode={waConfig?.mode || "OFF"}
      />
    </div>
  );
}
