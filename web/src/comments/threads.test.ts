import { describe, expect, it } from "vitest";
import type { AnchorStatus, Comment, Thread } from "../api/comments";
import { canComment, canDeleteComment, canEditComment, canResolve, excerpt, filterThreads, groupThreads, openFirst, orphanReason, replyCount, threadsOfAnchor } from "./threads";

const user = (id: string) => ({ id, name: id });
const comment = (id: string, body: string | null, author = "u1", deleted = false): Comment => ({
  id,
  author: user(author),
  agent: null,
  body,
  created_at: "2026-01-01T00:00:00Z",
  edited_at: null,
  deleted,
});
let n = 0;
const thread = (o: Partial<Thread> & { table?: string; column?: string | null; status?: AnchorStatus }): Thread => ({
  id: `t${++n}`,
  file_id: "f1",
  file_path: "a.schm",
  anchor: { table: o.table ?? "db.users", column: o.column === undefined ? null : o.column },
  anchor_status: o.status ?? "ok",
  created_by: user("u1"),
  created_at: "2026-01-01T00:00:00Z",
  resolved_at: null,
  resolved_by: null,
  last_activity_at: "2026-01-01T00:00:00Z",
  comments: [comment("c", "hello")],
  ...o,
});

describe("filterThreads", () => {
  const open = thread({});
  const resolved = thread({ resolved_at: "2026-01-02T00:00:00Z" });
  const orphan = thread({ status: "missing_column", column: "x" });
  const all = [open, resolved, orphan];
  it("filters by tab", () => {
    expect(filterThreads(all, { tab: "open", orphanedOnly: false })).toEqual([open, orphan]);
    expect(filterThreads(all, { tab: "resolved", orphanedOnly: false })).toEqual([resolved]);
    expect(filterThreads(all, { tab: "all", orphanedOnly: false })).toEqual(all);
  });
  it("keeps only orphans on request", () => {
    expect(filterThreads(all, { tab: "all", orphanedOnly: true })).toEqual([orphan]);
    expect(filterThreads(all, { tab: "resolved", orphanedOnly: true })).toEqual([]);
  });
});

describe("groupThreads", () => {
  it("groups by file (by path), then by anchor, newest first", () => {
    const a1 = thread({ file_path: "b.schm", file_id: "f2", column: "id", last_activity_at: "2026-03-01T00:00:00Z" });
    const a2 = thread({ file_path: "a.schm", column: "email", last_activity_at: "2026-02-01T00:00:00Z" });
    const a3 = thread({ file_path: "a.schm", column: "email", last_activity_at: "2026-02-05T00:00:00Z" });
    const a4 = thread({ file_path: "a.schm", column: null, last_activity_at: "2026-04-01T00:00:00Z" });
    const groups = groupThreads([a1, a2, a3, a4]);
    expect(groups.map((g) => g.path)).toEqual(["a.schm", "b.schm"]);
    expect(groups[0]!.anchors.map((a) => a.anchor.column)).toEqual([null, "email"]);
    expect(groups[0]!.anchors[1]!.threads).toEqual([a3, a2]);
    expect(groups[1]!.anchors).toHaveLength(1);
  });
  it("keeps deleted files apart by path", () => {
    const x = thread({ file_id: null, file_path: "gone.schm", status: "missing_file" });
    const y = thread({ file_id: null, file_path: "gone2.schm", status: "missing_file" });
    expect(groupThreads([x, y]).map((g) => [g.fileId, g.path])).toEqual([
      [null, "gone.schm"],
      [null, "gone2.schm"],
    ]);
  });
});

describe("threadsOfAnchor", () => {
  const a = thread({ column: "id" });
  const b = thread({ column: null });
  const c = thread({ column: "id", file_id: null, file_path: "gone.schm", status: "missing_file" });
  const ref = { fileId: "f1", filePath: "a.schm", table: "db.users", status: "ok" as const };
  it("matches table and column in the file", () => {
    expect(threadsOfAnchor([a, b, c], { ...ref, column: "id" })).toEqual([a]);
    expect(threadsOfAnchor([a, b, c], { ...ref, column: null })).toEqual([b]);
  });
  it("matches a deleted file by path", () => {
    expect(threadsOfAnchor([a, c], { ...ref, fileId: null, filePath: "gone.schm", column: "id" })).toEqual([c]);
    expect(threadsOfAnchor([a, c], { ...ref, fileId: null, filePath: "other.schm", column: "id" })).toEqual([]);
  });
});

describe("text helpers", () => {
  it("excerpts the first live comment on one line", () => {
    const t = thread({ comments: [comment("a", null, "u1", true), comment("b", "line one\n\n  line   two"), comment("c", "reply")] });
    expect(excerpt(t)).toBe("line one line two");
    expect(replyCount(t)).toBe(1);
    expect(excerpt(thread({ comments: [comment("a", "x".repeat(300))] }), 20)).toHaveLength(20);
  });
  it("explains orphans", () => {
    expect(orphanReason("ok")).toBeNull();
    expect(orphanReason("missing_column", "email")).toContain("email");
    expect(orphanReason("missing_table")).toContain("table");
    expect(orphanReason("missing_file")).toContain("file");
  });
  it("splits open and resolved", () => {
    const o = thread({});
    const r = thread({ resolved_at: "2026-01-02T00:00:00Z" });
    expect(openFirst([r, o])).toEqual({ open: [o], resolved: [r] });
  });
});

describe("permissions", () => {
  const mine = comment("m", "x", "me");
  const theirs = comment("t", "x", "other");
  const asCommenter = { userId: "me", role: "commenter" as const };
  const asEditor = { userId: "me", role: "editor" as const };
  it("needs a signed-in commenter to write", () => {
    expect(canComment({ userId: null, role: "viewer" })).toBe(false);
    expect(canComment({ userId: "me", role: "viewer" })).toBe(false);
    expect(canComment(asCommenter)).toBe(true);
  });
  it("lets authors edit and delete their own, editors delete any", () => {
    expect(canEditComment(asCommenter, mine)).toBe(true);
    expect(canEditComment(asEditor, theirs)).toBe(false);
    expect(canDeleteComment(asCommenter, theirs)).toBe(false);
    expect(canDeleteComment(asEditor, theirs)).toBe(true);
    expect(canDeleteComment(asCommenter, { ...mine, deleted: true })).toBe(false);
  });
  it("lets the creator or an editor resolve", () => {
    const own = thread({ created_by: user("me") });
    const foreign = thread({ created_by: user("other") });
    expect(canResolve(asCommenter, own)).toBe(true);
    expect(canResolve(asCommenter, foreign)).toBe(false);
    expect(canResolve(asEditor, foreign)).toBe(true);
  });
});
