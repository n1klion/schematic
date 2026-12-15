import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A floating notice over the canvas (top centre) with optional actions. */
export function Banner({ role, className, children }: { role: "status" | "alert"; className?: string; children: ReactNode }) {
  return (
    <div
      role={role}
      className={cn(
        "absolute top-2.5 left-1/2 z-2 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-lg border bg-card px-3 py-1.5 text-sm text-card-foreground shadow-lg",
        role === "alert" && "border-warning/60",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Text over an empty canvas ("Loading…", "no files"). */
export function CanvasNote({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground">{children}</div>;
}
