import { TableSkeleton } from "@/components/ui/Skeletons";

export default function TakeWorkshopAttendanceLoading() {
  return <TableSkeleton rows={12} columns={4} />;
}
