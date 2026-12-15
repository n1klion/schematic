import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface PanelProps {
  /** The header row: usually `PanelTitle` and `PanelClose`. */
  header: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A side panel of the inspector column: a header row and a scrollable body. */
export function Panel({ header, children, className }: PanelProps) {
  return (
    <div className="flex h-full w-(--inspector-w) flex-col overflow-hidden bg-background text-sm text-foreground">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">{header}</div>
      <div className={cn("flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pt-2.5 pb-4", className)}>{children}</div>
    </div>
  );
}

export function PanelTitle({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return (
    <h2 className={cn("min-w-0 flex-1 truncate text-sm font-semibold", className)} title={title}>
      {children}
    </h2>
  );
}

export function PanelClose({ label, title, onClick }: { label: string; title?: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" title={title ?? label} aria-label={label} onClick={onClick}>
      <X />
    </Button>
  );
}

/** A short status line in a panel ("Loading…", "No files", an error). */
export function Note({ children, error, role }: { children: ReactNode; error?: boolean; role?: "alert" | "status" }) {
  return (
    <div className={cn("text-sm", error ? "text-destructive" : "text-muted-foreground")} role={role}>
      {children}
    </div>
  );
}
