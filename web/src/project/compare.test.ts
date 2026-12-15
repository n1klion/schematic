import { describe, expect, it } from "vitest";
import type { DiffFile } from "../api/projects";
import { baseRef, compareHint, compareTitle, effectiveTarget, legendLabels, markFiles } from "./compare";

const prev = { kind: "previous" } as const;
const draft = { kind: "draft" } as const;
const rev = (number: number) => ({ kind: "revision", number }) as const;

describe("effectiveTarget", () => {
  it("drops comparisons that mean nothing", () => {
    expect(effectiveTarget(null, 5)).toBeNull();
    expect(effectiveTarget(prev, 1)).toBeNull();
    expect(effectiveTarget(rev(5), 5)).toBeNull();
  });
  it("keeps the others", () => {
    expect(effectiveTarget(prev, 2)).toEqual(prev);
    expect(effectiveTarget(draft, 1)).toEqual(draft);
    expect(effectiveTarget(rev(3), 5)).toEqual(rev(3));
  });
});

describe("baseRef", () => {
  it("names the version the target stands for", () => {
    expect(baseRef(prev, 5)).toBe(4);
    expect(baseRef(draft, 5)).toBe("draft");
    expect(baseRef(rev(2), 5)).toBe(2);
  });
});

describe("labels", () => {
  it("states the direction", () => {
    expect(compareTitle(prev, 5)).toBe("Changes in r5 since r4");
    expect(compareTitle(rev(2), 5)).toBe("Changes in r5 since r2");
    expect(compareTitle(rev(8), 5)).toBe("r5 vs newer r8");
    expect(compareTitle(draft, 5)).toBe("Draft vs r5");
    expect(compareHint(draft, 5)).toContain("restoring");
    expect(compareHint(rev(8), 5)).toContain("only in r8");
  });
  it("words the legend after the base", () => {
    expect(legendLabels(prev, 5)).toEqual({ added: "New", modified: "Changed", removed: "Removed" });
    expect(legendLabels(draft, 5).removed).toBe("Only in draft");
    expect(legendLabels(rev(8), 5).added).toBe("Not in r8");
  });
});

describe("markFiles", () => {
  const diff = [
    { path: "a.schm", status: "added" },
    { path: "b.schm", status: "changed" },
    { path: "c.schm", status: "removed" },
  ] as DiffFile[];
  const files = [{ path: "a.schm" }, { path: "b.schm" }, { path: "d.schm" }];

  it("marks the files of the shown revision and lists the removed ones", () => {
    const { marks, removed } = markFiles(files, diff);
    expect([...marks]).toEqual([
      ["a.schm", "added"],
      ["b.schm", "changed"],
    ]);
    expect(removed).toEqual(["c.schm"]);
  });

  it("inverts for the draft against its latest revision", () => {
    // `against=draft` on the latest revision: a is only in the revision (the draft deleted it), c only in the draft
    const { marks, removed } = markFiles([{ path: "c.schm" }, { path: "b.schm" }], diff, true);
    expect(marks.get("c.schm")).toBe("added");
    expect(marks.get("b.schm")).toBe("changed");
    expect(removed).toEqual(["a.schm"]);
  });

  it("is empty without a diff", () => {
    expect(markFiles(files, null)).toEqual({ marks: new Map(), removed: [] });
  });
});
