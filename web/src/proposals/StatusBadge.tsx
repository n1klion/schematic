import type { ProposalStatus } from "../api/proposals";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { STATUS_LABEL } from "./format";

const STATUS_CLASS: Record<ProposalStatus, string> = {
  open: "border-green-700 text-green-700 dark:border-green-400 dark:text-green-400",
  applied: "border-transparent bg-purple-600 text-white",
  rejected: "border-transparent bg-red-600 text-white",
  withdrawn: "",
};

/** The status of a proposal as a small uppercase badge. */
export function StatusBadge({ status, className }: { status: ProposalStatus; className?: string }) {
  return (
    <Badge variant={status === "withdrawn" ? "secondary" : "outline"} className={cn("px-1.5 text-[10px] tracking-wide uppercase", STATUS_CLASS[status], className)}>
      {STATUS_LABEL[status]}
    </Badge>
  );
}

/** "conflicts" marker of a proposal or one of its files. */
export function ConflictBadge({ children, title }: { children: string; title?: string }) {
  return (
    <Badge variant="outline" title={title} className="border-amber-700 px-1.5 text-amber-700 dark:border-amber-400 dark:text-amber-400">
      {children}
    </Badge>
  );
}
