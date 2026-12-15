import { describe, expect, it } from "vitest";
import { CHANGE_MARK, canModify, conflictText, countFiles, filesSummary, hasFile } from "./format";

describe("proposal formatting", () => {
  it("summarizes file counts", () => {
    expect(filesSummary({ added: 2, modified: 1, deleted: 0 })).toBe("+2 ~1 −0");
    expect(countFiles([
      { path: "a", change: "added", size: 1 },
      { path: "b", change: "modified", size: 1 },
      { path: "c", change: "deleted", size: null },
      { path: "d", change: "added", size: 1 },
    ])).toEqual({ added: 2, modified: 1, deleted: 1 });
    expect(CHANGE_MARK.deleted).toBe("−");
  });

  it("explains conflicts", () => {
    expect(conflictText("draft_changed")).toContain("draft");
    expect(conflictText("published_changed")).toContain("latest revision");
    expect(conflictText("something_new")).toBe("something_new");
  });

  it("lets the author or an editor change an open proposal", () => {
    const open = { status: "open" as const, author: { id: "u1", name: "Ann" } };
    expect(canModify(open, "u1", false, true)).toBe(true);
    expect(canModify(open, "u2", false, true)).toBe(false);
    expect(canModify(open, "u2", true, true)).toBe(true);
    expect(canModify(open, null, false, false)).toBe(false);
    expect(canModify({ ...open, status: "applied" }, "u1", true, true)).toBe(false);
    expect(canModify({ status: "open", author: null }, "u1", false, true)).toBe(false);
  });

  it("finds a file of the proposal", () => {
    const p = { files: [{ path: "a.schm", change: "added" as const, size: 1 }] };
    expect(hasFile(p, "a.schm")).toBe(true);
    expect(hasFile(p, "b.schm")).toBe(false);
    expect(hasFile(p, null)).toBe(false);
  });
});
