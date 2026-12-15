import { describe, expect, it } from "vitest";
import type { Notification } from "../api/notifications";
import { actorName, badgeText, notificationDetail, notificationPath, notificationVerb } from "./format";

const base: Notification = {
  id: "n1",
  kind: "thread_created",
  project: { id: "p1", name: "Shop" },
  thread_id: "t1",
  comment_id: "c1",
  revision_number: null,
  proposal_number: null,
  anchor: { table: "shop.orders", column: "status" },
  actor: { id: "u1", name: "Bob" },
  agent: null,
  excerpt: "Why nullable?",
  created_at: "2026-06-15T12:00:00Z",
  read_at: null,
};

describe("notificationVerb", () => {
  it("names the anchor of comments", () => {
    expect(notificationVerb(base)).toBe("commented on shop.orders.status");
    expect(notificationVerb({ ...base, anchor: { table: "shop.orders", column: null } })).toBe("commented on shop.orders");
    expect(notificationVerb({ ...base, kind: "reply" })).toBe("replied on shop.orders.status");
    expect(notificationVerb({ ...base, kind: "thread_resolved" })).toBe("resolved a thread on shop.orders.status");
  });

  it("copes with a missing anchor", () => {
    const n = { ...base, anchor: null };
    expect(notificationVerb(n)).toBe("started a thread");
    expect(notificationVerb({ ...n, kind: "reply" })).toBe("replied");
    expect(notificationVerb({ ...n, kind: "thread_resolved" })).toBe("resolved a thread");
  });

  it("puts the revision message into the verb", () => {
    const n: Notification = { ...base, kind: "revision_published", thread_id: null, comment_id: null, anchor: null, revision_number: 3, excerpt: "Add orders" };
    expect(notificationVerb(n)).toBe("published revision 3 — Add orders");
    expect(notificationVerb({ ...n, excerpt: "" })).toBe("published revision 3");
    expect(notificationDetail(n)).toBe("");
    expect(notificationDetail(base)).toBe("Why nullable?");
  });

  it("describes proposal kinds with number and title", () => {
    const n: Notification = { ...base, kind: "proposal_created", thread_id: null, comment_id: null, anchor: null, proposal_number: 7, excerpt: "Add status" };
    expect(notificationVerb(n)).toBe("proposed #7 — Add status");
    expect(notificationVerb({ ...n, kind: "proposal_applied" })).toBe("applied your proposal #7 — Add status");
    expect(notificationVerb({ ...n, kind: "proposal_rejected", excerpt: "" })).toBe("rejected your proposal #7");
    expect(notificationDetail(n)).toBe("");
  });

  it("names a deleted actor", () => {
    expect(actorName(base)).toBe("Bob");
    expect(actorName({ ...base, actor: null })).toBe("Someone");
    expect(actorName({ ...base, agent: { token_id: "t1", name: "Claude Code" } })).toBe("Claude Code (agent of Bob)");
  });
});

describe("notificationPath", () => {
  it("opens the thread of comment kinds and the project otherwise", () => {
    expect(notificationPath(base)).toBe("/p/p1?thread=t1");
    expect(notificationPath({ ...base, kind: "revision_published", thread_id: null })).toBe("/p/p1");
  });

  it("opens the proposal review for proposal kinds", () => {
    const n: Notification = { ...base, kind: "proposal_applied", thread_id: null, proposal_number: 7 };
    expect(notificationPath(n)).toBe("/p/p1/proposals/7");
  });
});

describe("badgeText", () => {
  it("hides zero and caps at 99+", () => {
    expect([0, 1, 99, 100, 5000].map(badgeText)).toEqual(["", "1", "99", "99+", "99+"]);
  });
});
