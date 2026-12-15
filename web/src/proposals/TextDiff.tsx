import { type ReactElement, useMemo, useState } from "react";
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

  if (added === 0 && removed === 0) return <div className="list-note">No text changes</div>;

  const shown: ReactElement[] = [];
  let count = 0;
  for (let i = 0; i < rows.length && (all || count < ROW_CAP); i++) {
    const r = rows[i]!;
    if (r.type === "skip" && !open.has(i)) {
      shown.push(
        <button key={i} className="text-diff-skip" onClick={() => setOpen((s) => new Set(s).add(i))}>
          ⋯ {r.lines.length} unchanged lines
        </button>,
      );
      count++;
      continue;
    }
    const lines = r.type === "line" ? [r.op] : r.lines;
    for (const l of lines) {
      shown.push(
        <div key={`${i}:${l.a ?? ""}:${l.b ?? ""}`} className={`text-diff-line ${l.kind}`}>
          <span className="ln">{l.a ?? ""}</span>
          <span className="ln">{l.b ?? ""}</span>
          <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
          <span className="code">{l.text === "" ? " " : l.text}</span>
        </div>,
      );
      count++;
    }
  }
  return (
    <div className="text-diff">
      <div className="muted text-diff-head">
        <span className="chg-added">+{added}</span> <span className="chg-removed">−{removed}</span>
        {!diff.exact && " · too many changes for a minimal diff: the changed block is shown as removed and added"}
      </div>
      <div className="text-diff-body" role="table" aria-label="Text diff">
        {shown}
      </div>
      {!all && count >= ROW_CAP && (
        <button className="small load-more" onClick={() => setAll(true)}>
          Show the rest
        </button>
      )}
    </div>
  );
}
