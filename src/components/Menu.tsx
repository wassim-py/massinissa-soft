import { getAuthSession } from "@/lib/auth";
import Image from "next/image";
import { Link } from "@/i18n/navigation";
import { getTranslations } from "next-intl/server";
import { canAccessMenuItem } from "@/lib/permissions";

import SidebarAnnouncementBadge from "./announcements/SidebarAnnouncementBadge";
import NavPendingIndicator from "./NavPendingIndicator";
import { MessageCircle } from "lucide-react";
import prisma from "@/lib/prisma";
import { getAlgiersDayBounds } from "@/lib/algiersDate";
import { filterActiveStudentNotifications } from "@/lib/whatsappUtils";

const menuConfig = [
  {
    titleKey: "mainMenu",
    items: [
      {
        icon: "/home.png",
        key: "home",
        href: "/",
      },
      {
        icon: "/teacher.png",
        key: "teachers",
        href: "/list/teachers",
      },
      {
        icon: "/student.png",
        key: "students",
        href: "/list/students",
      },
      {
        icon: "/parent.png",
        key: "parents",
        href: "/list/parents",
      },
      {
        icon: "/subject.png",
        key: "subjects",
        href: "/list/subjects",
      },
      {
        icon: "/class.png",
        key: "classes",
        href: "/list/classes",
      },
      {
        icon: "/lesson.png",
        key: "lessons",
        href: "/list/lessons",
      },
      {
        icon: "/attendance.png",
        key: "attendance",
        href: "/list/attendance",
      },
      {
        icon: "/payment.png",
        key: "payments",
        href: "/list/payments",
      },
      {
        icon: "/announcement.png",
        key: "announcements",
        href: "/list/announcements",
      },
      {
        icon: "whatsapp",
        key: "whatsappQueue",
        href: "/list/whatsapp-queue",
      },
      {
        icon: "/workshop.png",
        key: "workshops",
        href: "/list/workshops",
      },
      {
        icon: "/subject.png",
        key: "formations",
        href: "/list/formations",
      },
      {
        icon: "/finance1.png",
        key: "dailyLedger",
        href: "/list/daily-ledger",
      },
      {
        icon: "/finance.png",
        key: "finance",
        href: "/list/finance",
      },
      {
        icon: "/setting.png",
        key: "configuration",
        href: "/admin/configuration",
      },
    ],
  },
];

const Menu = async () => {
  const session = await getAuthSession();
  const rawRole = session.rawRole || "";
  const t = await getTranslations("navigation");

  let waPendingCount = 0;
  if (session.isOwner || session.isBranchAdmin) {
    try {
      const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds();
      const pendingToday = await prisma.whatsAppNotification.findMany({
        where: {
          status: "PENDING_MANUAL",
          createdAt: { gte: startOfTodayAlgiers },
          student: {
            enrollments: {
              some: {
                status: "ACTIVE",
                class: { isCompleted: false, isPaused: false },
              },
            },
          },
          ...(!session.isOwner && session.branchIds.length > 0
            ? { branchId: { in: session.branchIds } }
            : {}),
        },
        select: { studentId: true, classId: true },
      });
      const activePending = await filterActiveStudentNotifications(pendingToday);
      waPendingCount = activePending.length;
    } catch {
      waPendingCount = 0;
    }
  }

  return (
    <nav className="flex flex-col gap-4 text-sm">
      {menuConfig.map((section) => (
        <div className="flex flex-col gap-1" key={section.titleKey}>
          <span className="text-muted font-semibold text-[11px] uppercase tracking-wider my-2 px-3">
            {t(section.titleKey)}
          </span>
          {section.items.map((item) => {
            if (canAccessMenuItem(rawRole, item.key)) {
              return (
                <Link
                  href={item.href}
                  key={item.key}
                  className="flex items-center justify-start gap-3 text-gray-700 hover:text-primary font-medium py-2 px-3 rounded-lg hover:bg-primary-light/70 active:bg-primary-light transition-colors"
                >
                  {item.icon === "whatsapp" ? (
                    <MessageCircle className="w-5 h-5 shrink-0 text-emerald-600" />
                  ) : (
                    <Image
                      src={item.icon}
                      alt=""
                      width={20}
                      height={20}
                      className="shrink-0"
                    />
                  )}
                  <span className="text-table-body">{t(item.key)}</span>
                  {item.key === "announcements" && <SidebarAnnouncementBadge />}
                  {item.key === "whatsappQueue" && waPendingCount > 0 && (
                    <span className="ms-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                      {waPendingCount > 99 ? "99+" : waPendingCount}
                    </span>
                  )}
                  <NavPendingIndicator />
                </Link>
              );
            }
            return null;
          })}
        </div>
      ))}
    </nav>
  );
};

export default Menu;
