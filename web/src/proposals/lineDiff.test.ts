import { describe, expect, it } from "vitest";
import { countChanges, diffLines, splitLines, toRows } from "./lineDiff";

const join = (...l: string[]) => l.join("\n") + "\n";
/** Rebuilds both texts from a diff: the old one from eq+del lines, the new one from eq+add lines. */
const sides = (d: ReturnType<typeof diffLines>) => ({
  old: d.lines.filter((l) => l.kind !== "add").map((l) => l.text),
  next: d.lines.filter((l) => l.kind !== "del").map((l) => l.text),
});

describe("splitLines", () => {
  it("ignores a final line break and handles CRLF and empty text", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffLines", () => {
  it("reports no changes for equal texts", () => {
    const d = diffLines(join("a", "b"), join("a", "b"));
    expect(d.exact).toBe(true);
    expect(d.lines.every((l) => l.kind === "eq")).toBe(true);
    expect(d.lines.map((l) => [l.a, l.b])).toEqual([[1, 1], [2, 2]]);
  });

  it("finds an insertion, a deletion and a change with line numbers", () => {
    const d = diffLines(join("a", "b", "c", "d"), join("a", "x", "c", "d", "e"));
    expect(d.lines.map((l) => `${l.kind}:${l.text}`)).toEqual(["eq:a", "del:b", "add:x", "eq:c", "eq:d", "add:e"]);
    const del = d.lines.find((l) => l.kind === "del")!;
    expect([del.a, del.b]).toEqual([2, null]);
    const add = d.lines.find((l) => l.text === "e")!;
    expect([add.a, add.b]).toEqual([null, 5]);
    expect(countChanges(d.lines)).toEqual({ added: 2, removed: 1 });
  });

  it("handles an empty side", () => {
    expect(diffLines("", join("a", "b")).lines.map((l) => l.kind)).toEqual(["add", "add"]);
    expect(diffLines(join("a"), "").lines.map((l) => l.kind)).toEqual(["del"]);
    expect(diffLines("", "").lines).toEqual([]);
  });

  it("is minimal on interleaved edits", () => {
    const a = ["1", "2", "3", "4", "5", "6", "7", "8"];
    const b = ["1", "3", "4", "x", "5", "6", "8", "9"];
    const d = diffLines(a.join("\n"), b.join("\n"));
    expect(sides(d)).toEqual({ old: a, next: b });
    expect(countChanges(d.lines)).toEqual({ added: 2, removed: 2 });
  });

  it("round-trips random edits", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let round = 0; round < 50; round++) {
      const a = Array.from({ length: 30 }, (_, i) => `l${i}`);
      const b = a.filter(() => rnd() > 0.2);
      for (let k = 0; k < 5; k++) b.splice(Math.floor(rnd() * b.length), 0, `n${round}${k}`);
      const d = diffLines(a.join("\n"), b.join("\n"));
      expect(d.exact).toBe(true);
      expect(sides(d)).toEqual({ old: a, next: b });
    }
  });

  it("falls back to remove-all/add-all beyond the edit cap", () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`).join("\n");
    const d = diffLines(a, b, 10);
    expect(d.exact).toBe(false);
    expect(countChanges(d.lines)).toEqual({ added: 50, removed: 50 });
    expect(d.lines.slice(0, 50).every((l) => l.kind === "del")).toBe(true);
  });

  it("keeps the common head and tail exact even when the middle falls back", () => {
    const mid = (p: string) => Array.from({ length: 40 }, (_, i) => `${p}${i}`);
    const d = diffLines(["top", ...mid("a"), "end"].join("\n"), ["top", ...mid("b"), "end"].join("\n"), 5);
    expect(d.exact).toBe(false);
    expect(d.lines[0]).toMatchObject({ kind: "eq", text: "top", a: 1, b: 1 });
    expect(d.lines[d.lines.length - 1]).toMatchObject({ kind: "eq", text: "end", a: 42, b: 42 });
  });

  it("handles a big file with one change quickly", () => {
    const base = Array.from({ length: 50_000 }, (_, i) => `line ${i}`);
    const next = [...base];
    next[25_000] = "changed";
    const t0 = performance.now();
    const d = diffLines(base.join("\n"), next.join("\n"));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(countChanges(d.lines)).toEqual({ added: 1, removed: 1 });
  });
});

describe("toRows", () => {
  const lines = (n: number, change: number[]) =>
    diffLines(
      Array.from({ length: n }, (_, i) => `l${i}`).join("\n"),
      Array.from({ length: n }, (_, i) => (change.includes(i) ? `x${i}` : `l${i}`)).join("\n"),
    ).lines;

  it("folds unchanged runs but keeps the context around changes", () => {
    const rows = toRows(lines(30, [15]), 3);
    expect(rows.filter((r) => r.type === "skip").map((r) => (r.type === "skip" ? r.lines.length : 0))).toEqual([12, 11]);
    const shown = rows.flatMap((r) => (r.type === "line" ? [r.op.text] : []));
    expect(shown).toEqual(["l12", "l13", "l14", "l15", "x15", "l16", "l17", "l18"]);
  });

  it("does not fold a run of one or two lines and merges close changes", () => {
    const rows = toRows(lines(20, [5, 12]), 3);
    expect(rows.some((r) => r.type === "skip" && r.lines.length < 2)).toBe(false);
    expect(toRows(lines(14, [3, 10]), 3).every((r) => r.type === "line")).toBe(true);
  });

  it("returns a single skip for an unchanged file and nothing for no lines", () => {
    expect(toRows(lines(10, []), 3)).toEqual([{ type: "skip", lines: expect.any(Array) }]);
    expect(toRows([])).toEqual([]);
  });
});
