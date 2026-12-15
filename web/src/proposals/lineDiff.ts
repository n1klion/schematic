// A line diff (Myers, O(ND)) for the text view of a proposal file, and its unified-diff presentation.

export type LineKind = "eq" | "add" | "del";

export interface LineOp {
  kind: LineKind;
  text: string;
  /** 1-based line number in the old text (null for an added line). */
  a: number | null;
  /** 1-based line number in the new text (null for a removed line). */
  b: number | null;
}

export interface LineDiff {
  lines: LineOp[];
  /** False when the texts differ by more than `maxEdits` lines: the changed middle is then shown as one removal
   * followed by one addition instead of a minimal diff. */
  exact: boolean;
}

/** Edit distance up to which the minimal diff is searched; beyond it the middle becomes "remove all, add all". */
export const MAX_EDITS = 1000;

/** Lines of a text; a final line break does not start another line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Shortest edit script from `a` to `b` as `[kind, index]` pairs in order, or null when it needs more than `cap` edits. */
function myers(a: string[], b: string[], cap: number): { kind: LineKind; i: number }[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, cap);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return null;
  const ops: { kind: LineKind; i: number }[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const t = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && t[off + k - 1]! < t[off + k + 1]!) ? k + 1 : k - 1;
    const prevX = t[off + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: "eq", i: x - 1 });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ kind: "add", i: prevY });
      else ops.push({ kind: "del", i: prevX });
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

/** The line diff from `oldText` to `newText`. Equal prefix and suffix are cut off first, so a small edit in a huge file is cheap. */
export function diffLines(oldText: string, newText: string, maxEdits: number = MAX_EDITS): LineDiff {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ma = a.slice(head, a.length - tail);
  const mb = b.slice(head, b.length - tail);

  const lines: LineOp[] = [];
  let exact = true;
  const push = (kind: LineKind, text: string, ai: number | null, bi: number | null) =>
    lines.push({ kind, text, a: ai === null ? null : ai + 1, b: bi === null ? null : bi + 1 });
  for (let i = 0; i < head; i++) push("eq", a[i]!, i, i);

  let x = head;
  let y = head;
  const script = ma.length === 0 || mb.length === 0 ? [] : myers(ma, mb, maxEdits);
  if (ma.length === 0) for (const t of mb) push("add", t, null, y++);
  else if (mb.length === 0) for (const t of ma) push("del", t, x++, null);
  else if (script === null) {
    exact = false;
    for (const t of ma) push("del", t, x++, null);
    for (const t of mb) push("add", t, null, y++);
  } else {
    for (const op of script) {
      if (op.kind === "eq") push("eq", ma[op.i]!, x++, y++);
      else if (op.kind === "del") push("del", ma[op.i]!, x++, null);
      else push("add", mb[op.i]!, null, y++);
    }
  }
  for (let i = 0; i < tail; i++) push("eq", a[a.length - tail + i]!, a.length - tail + i, b.length - tail + i);
  return { lines, exact };
}

/** A row of the unified view: a line, or a run of unchanged lines folded away. */
export type Row = { type: "line"; op: LineOp } | { type: "skip"; lines: LineOp[] };

/** Keeps `context` unchanged lines around every change and folds longer unchanged runs (a run of one line is never folded). */
export function toRows(lines: LineOp[], context = 3): Row[] {
  const rows: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== "eq") {
      rows.push({ type: "line", op: lines[i++]! });
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j]!.kind === "eq") j++;
    const run = lines.slice(i, j);
    const before = i === 0 ? 0 : context;
    const after = j === lines.length ? 0 : context;
    const hidden = run.length - before - after;
    if (hidden < 2) {
      for (const op of run) rows.push({ type: "line", op });
    } else {
      for (const op of run.slice(0, before)) rows.push({ type: "line", op });
      rows.push({ type: "skip", lines: run.slice(before, run.length - after) });
      for (const op of run.slice(run.length - after)) rows.push({ type: "line", op });
    }
    i = j;
  }
  return rows;
}

/** Number of added and removed lines. */
export function countChanges(lines: LineOp[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === "add") added++;
    else if (l.kind === "del") removed++;
  }
  return { added, removed };
}
