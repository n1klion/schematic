import { describe, expect, it } from "vitest";
import { isPlainClick, matchRoute, parseProposalsParam, parseThreadParam, proposalPath, proposalsListPath, revisionPath } from "./router";

describe("matchRoute", () => {
  it("matches the static routes", () => {
    expect(matchRoute("/")).toEqual({ name: "home" });
    expect(matchRoute("/examples")).toEqual({ name: "examples" });
    expect(matchRoute("/examples/")).toEqual({ name: "examples" });
    expect(matchRoute("/settings/tokens")).toEqual({ name: "tokens" });
    expect(matchRoute("/settings")).toEqual({ name: "notFound" });
    expect(matchRoute("/settings/tokens/x")).toEqual({ name: "notFound" });
  });

  it("extracts project and file ids", () => {
    expect(matchRoute("/p/abc")).toEqual({ name: "project", projectId: "abc", fileId: null });
    expect(matchRoute("/p/abc/f/def")).toEqual({ name: "project", projectId: "abc", fileId: "def" });
  });

  it("matches revisions, optionally with a file path", () => {
    expect(matchRoute("/p/abc/r/3")).toEqual({ name: "revision", projectId: "abc", number: 3, path: null });
    expect(matchRoute("/p/abc/r/12/f/schema.schm")).toEqual({ name: "revision", projectId: "abc", number: 12, path: "schema.schm" });
    expect(matchRoute("/p/abc/r/3/f/billing%2Ftables.schm")).toMatchObject({ path: "billing/tables.schm" });
    expect(matchRoute("/p/abc/r/3/f/billing/tables.schm")).toMatchObject({ path: "billing/tables.schm" });
    for (const p of ["/p/abc/r", "/p/abc/r/0", "/p/abc/r/x", "/p/abc/r/-1", "/p/abc/r/3/f", "/p/abc/r/3/x/y", "/p/abc/r/3/4"]) {
      expect(matchRoute(p)).toEqual({ name: "notFound" });
    }
  });

  it("builds revision paths that match back", () => {
    for (const path of [null, "schema.schm", "billing/tables.schm"]) {
      expect(matchRoute(revisionPath("abc", 7, path))).toEqual({ name: "revision", projectId: "abc", number: 7, path });
    }
  });

  it("matches proposals, optionally with a file path", () => {
    expect(matchRoute("/p/abc/proposals/4")).toEqual({ name: "proposal", projectId: "abc", number: 4, path: null });
    expect(matchRoute("/p/abc/proposals/4/f/billing%2Ftables.schm")).toEqual({ name: "proposal", projectId: "abc", number: 4, path: "billing/tables.schm" });
    expect(matchRoute("/p/abc/proposals/4/f/billing/tables.schm")).toMatchObject({ path: "billing/tables.schm" });
    for (const p of ["/p/abc/proposals", "/p/abc/proposals/0", "/p/abc/proposals/x", "/p/abc/proposals/4/f", "/p/abc/proposals/4/x/y", "/p/abc/proposals/4/5"]) {
      expect(matchRoute(p)).toEqual({ name: "notFound" });
    }
    for (const path of [null, "schema.schm", "a b/tables.schm"]) {
      expect(matchRoute(proposalPath("abc", 7, path))).toEqual({ name: "proposal", projectId: "abc", number: 7, path });
    }
  });

  it("reads the proposals panel param", () => {
    expect(parseProposalsParam("?panel=proposals")).toBe(true);
    expect(parseProposalsParam("?panel=x")).toBe(false);
    expect(parseProposalsParam("")).toBe(false);
    expect(proposalsListPath("abc")).toBe("/p/abc?panel=proposals");
  });

  it("extracts the share token and decodes it", () => {
    expect(matchRoute("/s/tok%2Fen")).toEqual({ name: "share", token: "tok/en" });
  });

  it("treats everything else as unknown", () => {
    for (const p of ["/nope", "/p", "/p/", "/p/a/f", "/p/a/x/b", "/p/a/f/b/c", "/s", "/s/a/b", "//", "/p//f/x", "/p/%E0%A4"]) {
      expect(matchRoute(p)).toEqual({ name: "notFound" });
    }
  });
});

describe("isPlainClick", () => {
  const base = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  it("accepts a plain left click only", () => {
    expect(isPlainClick(base)).toBe(true);
    expect(isPlainClick({ ...base, button: 1 })).toBe(false);
    expect(isPlainClick({ ...base, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...base, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...base, defaultPrevented: true })).toBe(false);
  });
});

describe("parseThreadParam", () => {
  it("reads the thread id of a query string", () => {
    const id = "019e0000-0000-7000-8000-00000000abcd";
    expect(parseThreadParam(`?thread=${id}`)).toBe(id);
    expect(parseThreadParam(`?a=1&thread=${id.toUpperCase()}`)).toBe(id);
  });

  it("ignores a missing, empty or malformed value", () => {
    expect(parseThreadParam("")).toBeNull();
    expect(parseThreadParam("?thread=")).toBeNull();
    expect(parseThreadParam("?file=abc")).toBeNull();
    expect(parseThreadParam("?thread=<script>")).toBeNull();
    expect(parseThreadParam("?thread=abc")).toBeNull();
  });
});
