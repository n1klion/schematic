import { type ReactElement, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ADDED_TEXT, REMOVED_TEXT } from "../project/DiffView";
import { Note } from "../project/Panel";
import { countChanges, diffLines, toRows } from "./lineDiff";

/** Rows drawn at once; a diff with more changed lines shows the rest on request. */
const ROW_CAP = 1500;

/** A unified diff of two texts: +/- gutters with line numbers, unchanged context folded (click to unfold). */
export function TextDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const diff = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const rows = useMemo(() => toRows(diff.lines), [diff]);
  const { added, removed } = useMemo(() => countChanges(diff.lines), [diff]);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [all, setAll] = useState(false);

  if (added === 0 && removed === 0) return <Note>No text changes</Note>;

  const shown: ReactElement[] = [];
  let count = 0;
  for (let i = 0; i < rows.length && (all || count < ROW_CAP); i++) {
    const r = rows[i]!;
    if (r.type === "skip" && !open.has(i)) {
      shown.push(
        <button key={i} className="block w-full cursor-pointer border-0 bg-accent px-2 py-0.5 text-left text-muted-foreground" onClick={() => setOpen((s) => new Set(s).add(i))}>
          ⋯ {r.lines.length} unchanged lines
        </button>,
      );
      count++;
      continue;
    }
    const lines = r.type === "line" ? [r.op] : r.lines;
    for (const l of lines) {
      shown.push(
        <div key={`${i}:${l.a ?? ""}:${l.b ?? ""}`} className={cn("flex min-w-max whitespace-pre", l.kind === "add" && "bg-green-600/20", l.kind === "del" && "bg-red-500/20")}>
          <span className="w-9 flex-none pr-1.5 text-right text-muted-foreground select-none">{l.a ?? ""}</span>
          <span className="w-9 flex-none pr-1.5 text-right text-muted-foreground select-none">{l.b ?? ""}</span>
          <span className={cn("w-3.5 flex-none text-center select-none", l.kind === "add" && ADDED_TEXT, l.kind === "del" && REMOVED_TEXT)}>{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
          <span>{l.text === "" ? " " : l.text}</span>
        </div>,
      );
      count++;
    }
  }
  return (
    <div>
      <div className="my-1 text-xs text-muted-foreground">
        <span className={cn("font-mono", ADDED_TEXT)}>+{added}</span> <span className={cn("font-mono", REMOVED_TEXT)}>−{removed}</span>
        {!diff.exact && " · too many changes for a minimal diff: the changed block is shown as removed and added"}
      </div>
      <div className="overflow-x-auto rounded-md border border-border bg-background font-mono text-xs" role="table" aria-label="Text diff">
        {shown}
      </div>
      {!all && count >= ROW_CAP && (
        <Button variant="outline" size="sm" className="mx-auto my-2 flex" onClick={() => setAll(true)}>
          Show the rest
        </Button>
      )}
    </div>
  );
}
