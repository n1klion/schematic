import { describe, expect, it } from "vitest";
import type { DiffFile } from "../api/projects";
import { formatSummary, groupDiff } from "./revisions";

describe("formatSummary", () => {
  it("shows added, removed and changed paths", () => {
    expect(formatSummary({ added: 1, removed: 0, changed: 2 })).toBe("+1 −0 ~2");
    expect(formatSummary({ added: 0, removed: 0, changed: 0 })).toBe("+0 −0 ~0");
  });
});

const change = (kind: DiffFile["changes"][number]["kind"], display: string) => ({ kind, display, object: "column", id: "x" });

describe("groupDiff", () => {
  const files: DiffFile[] = [
    { path: "a.schm", status: "removed", layout_changed: false, changes: [change("removed", "- table d.a")] },
    { path: "b.schm", status: "changed", layout_changed: true, changes: [change("renamed", "→ column d.t.x → d.t.y")] },
    { path: "c.schm", status: "added", layout_changed: false, changes: [change("added", "+ table d.c")] },
    { path: "d.schm", status: "changed", layout_changed: false, changes: [change("changed", "~ column d.t.z: type int → text")] },
  ];

  it("orders groups added, changed, removed and keeps file order", () => {
    const g = groupDiff(files);
    expect(g.map((x) => x.status)).toEqual(["added", "changed", "removed"]);
    expect(g[1]!.files.map((f) => f.path)).toEqual(["b.schm", "d.schm"]);
  });

  it("turns changes into typed lines and notes layout changes", () => {
    const changed = groupDiff(files)[1]!;
    expect(changed.files[0]!.lines).toEqual([
      { kind: "renamed", text: "→ column d.t.x → d.t.y" },
      { kind: "changed", text: "~ layout" },
    ]);
  });

  it("drops empty groups", () => {
    expect(groupDiff([])).toEqual([]);
    expect(groupDiff([files[2]!]).map((x) => x.status)).toEqual(["added"]);
  });
});
