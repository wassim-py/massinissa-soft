import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import {
  normalizeWorkshopText,
  matchesWorkshopParticipantSearch,
  type SearchableWorkshopParticipant,
} from "@/lib/workshopSearch";

const ROOT = process.cwd();
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

export async function runDawaratSearchAndUpcomingTests() {
  await describe("Dawarat: Roster Search, Attendance Search & Dashboard Upcoming Lessons", async () => {
    const sampleParticipants: SearchableWorkshopParticipant[] = [
      {
        name: "Amine Benali",
        chairNumber: 1,
        globalNumber: 1042,
        phone: "0550 11 22 33",
        parentPhones: ["0770 99 88 77"],
      },
      {
        name: "أحمد بن علي",
        chairNumber: 5,
        globalNumber: 2051,
        phone: "0661-44-55-66",
        parentPhones: [],
      },
      {
        name: "فاطمة الزهراء بوعلام",
        chairNumber: 12,
        globalNumber: 505,
        phone: "0555 00 11 22",
        parentPhones: ["0549 12 34 56"],
      },
      {
        name: "Élève Chérif",
        chairNumber: 15,
        globalNumber: 3001,
        phone: "0771 23 45 67",
      },
    ];

    test("DSU-01: normalizeWorkshopText normalizes Arabic diacritics/variants and French accents", () => {
      expect(normalizeWorkshopText("أَحْمَد إِبْرَاهِيم")).toBe("احمد ابراهيم");
      expect(normalizeWorkshopText("فاطمة الزهراء")).toBe("فاطمه الزهراء");
      expect(normalizeWorkshopText("يحيى مؤمن")).toBe("يحيي مومن");
      expect(normalizeWorkshopText("Élève Çà")).toBe("eleve ca");
    });

    test("DSU-02: matchesWorkshopParticipantSearch handles multi-word reversed names, Arabic/French variants, #chair, #globalNumber, and phones without single-digit phone noise", () => {
      // Empty query matches all
      expect(sampleParticipants.every((p) => matchesWorkshopParticipantSearch(p, "  "))).toBe(true);

      // Reversed multi-word Latin name
      const byReversedLatin = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "benali amine")
      );
      expect(byReversedLatin.length).toBe(1);
      expect(byReversedLatin[0].chairNumber).toBe(1);

      // Accent-insensitive French name
      const byFrench = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "cherif eleve")
      );
      expect(byFrench.length).toBe(1);
      expect(byFrench[0].chairNumber).toBe(15);

      // Arabic alef / taa marbuta normalization + reversed tokens
      const byArabic = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "بن علي احمد")
      );
      expect(byArabic.length).toBe(1);
      expect(byArabic[0].chairNumber).toBe(5);

      const byArabicTaa = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "بوعلام فاطمه")
      );
      expect(byArabicTaa.length).toBe(1);
      expect(byArabicTaa[0].chairNumber).toBe(12);

      // Single-digit chair search "5" or "#5" must match chair #5 (and NOT 0550/0555 phones!)
      const byChair5 = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "5")
      );
      expect(byChair5.map((p) => p.chairNumber)).toEqual([5]);

      const byHashChair5 = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "#5")
      );
      expect(byHashChair5.map((p) => p.chairNumber)).toEqual([5]);

      // "#1042" matches student globalNumber 1042
      const byGlobalNum = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "#1042")
      );
      expect(byGlobalNum.length).toBe(1);
      expect(byGlobalNum[0].name).toBe("Amine Benali");

      // Phone search (student phone & parent phone, ignoring spaces/dashes)
      const byStudentPhone = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "066144")
      );
      expect(byStudentPhone.length).toBe(1);
      expect(byStudentPhone[0].chairNumber).toBe(5);

      const byParentPhone = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "0549123456")
      );
      expect(byParentPhone.length).toBe(1);
      expect(byParentPhone[0].chairNumber).toBe(12);

      // Prefix "05" searches Algerian 05xx phones
      const by05Prefix = sampleParticipants.filter((p) =>
        matchesWorkshopParticipantSearch(p, "05")
      );
      expect(by05Prefix.map((p) => p.chairNumber).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1, 12]);
    });

    test("DSU-03: WorkshopRoster has search bar wired to matchesWorkshopParticipantSearch and computes chair numbers before filtering", () => {
      const rosterSrc = readSource("src/components/WorkshopRoster.tsx");
      const pageSrc = readSource("src/app/[locale]/(dashboard)/list/workshops/[id]/page.tsx");

      expect(rosterSrc).toContain("matchesWorkshopParticipantSearch");
      expect(rosterSrc).toContain("searchParticipantsPlaceholder");
      expect(rosterSrc).toContain("filteredParticipants.map");
      expect(rosterSrc).toContain("noParticipantsMatchingSearch");
      expect(pageSrc).toContain("globalNumber: true");
      expect(pageSrc).toContain("parentPhoneNumbers");
    });

    test("DSU-04: WorkshopAttendanceForm & WorkshopAttendanceGrid have search bars and submit ALL active participant hidden inputs even when filtered", () => {
      const formSrc = readSource("src/components/forms/WorkshopAttendanceForm.tsx");
      const gridSrc = readSource("src/components/workshops/WorkshopAttendanceGrid.tsx");
      const attPageSrc = readSource("src/app/[locale]/(dashboard)/list/attendance/workshop/[id]/page.tsx");

      // Attendance taking modal form has search bar, Enter-key guard, and hidden inputs outside filtered map
      expect(formSrc).toContain("matchesWorkshopParticipantSearch");
      expect(formSrc).toContain("searchParticipantsPlaceholder");
      expect(formSrc).toContain('if (e.key === "Enter")');
      expect(formSrc).toContain("activeParticipants.map((participant) => (");
      expect(formSrc).toContain('name={`attendance[${participant.id}]`}');
      expect(formSrc).toContain("filteredParticipants.map((participant) => {");

      // Ensure hidden input is rendered in activeParticipants loop and NOT duplicated inside filteredParticipants loop
      const hiddenIdx = formSrc.indexOf('name={`attendance[${participant.id}]`}');
      const filteredMapIdx = formSrc.indexOf("filteredParticipants.map((participant) => {");
      expect(hiddenIdx > 0).toBe(true);
      expect(filteredMapIdx > hiddenIdx).toBe(true);
      expect(formSrc.indexOf('name={`attendance[${participant.id}]`}', filteredMapIdx)).toBe(-1);

      // Attendance sheet grid upgrades search + supports initialSessionId deep-linking
      expect(gridSrc).toContain("matchesWorkshopParticipantSearch");
      expect(gridSrc).toContain("initialSessionId");
      expect(attPageSrc).toContain("searchParams: Promise<{ session?: string }>");
      expect(attPageSrc).toContain("initialSessionId={initialSessionId}");
    });

    test("DSU-05: Dashboard admin page queries today's WorkshopSessions and UpcomingLessons renders Dawarat with badge & attendance deep-link", () => {
      const adminSrc = readSource("src/app/[locale]/(dashboard)/admin/page.tsx");
      const upcomingSrc = readSource("src/components/dashboard/UpcomingLessons.tsx");
      const frSrc = readSource("messages/fr.json");
      const arSrc = readSource("messages/ar.json");

      expect(adminSrc).toContain("prisma.workshopSession.findMany");
      expect(adminSrc).toContain("workshopUpcomingLessonsData");
      expect(adminSrc).toContain("isWorkshop: true");
      expect(adminSrc).toContain("workshopId: w.id");
      expect(adminSrc).toContain("workshopSessionId: ws.id");

      expect(upcomingSrc).toContain("isWorkshop?: boolean");
      expect(upcomingSrc).toContain("workshopId?: number");
      expect(upcomingSrc).toContain("workshopSessionId?: number");
      expect(upcomingSrc).toContain("/list/attendance/workshop/${lesson.workshopId}?session=");
      expect(upcomingSrc).toContain("/list/workshops/${lesson.workshopId}");
      expect(upcomingSrc).toContain('t("workshop")');

      // Verify both locales define all new keys
      const fr = JSON.parse(frSrc);
      const ar = JSON.parse(arSrc);
      expect(Boolean(fr.workshops.searchParticipantsPlaceholder)).toBe(true);
      expect(Boolean(ar.workshops.searchParticipantsPlaceholder)).toBe(true);
      expect(Boolean(fr.dashboard.upcomingLessons.workshop)).toBe(true);
      expect(Boolean(ar.dashboard.upcomingLessons.workshop)).toBe(true);
      expect(Boolean(fr.dashboard.upcomingLessons.participantsCount)).toBe(true);
      expect(Boolean(ar.dashboard.upcomingLessons.participantsCount)).toBe(true);
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("dawarat-search-and-upcoming.test.ts")) {
  runDawaratSearchAndUpcomingTests()
    .then(() => {
      const ok = runner.printSummaryReport();
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
