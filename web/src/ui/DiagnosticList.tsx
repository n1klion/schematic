import type { Diagnostic } from "../model";
import { cn } from "@/lib/utils";

const CAP = 200;

/** `line:col code message`, errors first as the server sent them. */
export function DiagnosticList({ items, onPick }: { items: Diagnostic[]; onPick?: (index: number) => void }) {
  return (
    <ul className="m-0 list-none p-0">
      {items.slice(0, CAP).map((d, i) => (
        <li
          key={i}
          className={cn("py-[3px] text-xs break-words", onPick && "cursor-pointer hover:bg-accent")}
          onClick={onPick && (() => onPick(i))}
        >
          <span className="font-mono">
            {d.line}:{d.col}
          </span>{" "}
          <span className={cn("font-mono", d.severity === "error" && "text-destructive", d.severity === "warning" && "text-warning")}>{d.code}</span> {d.message}
        </li>
      ))}
      {items.length > CAP && <li className="py-[3px] text-xs text-muted-foreground">{items.length - CAP} more</li>}
    </ul>
  );
}
