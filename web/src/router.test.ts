import { describe, expect, it } from "vitest";
import { isPlainClick, matchRoute } from "./router";

describe("matchRoute", () => {
  it("matches the static routes", () => {
    expect(matchRoute("/")).toEqual({ name: "home" });
    expect(matchRoute("/examples")).toEqual({ name: "examples" });
    expect(matchRoute("/examples/")).toEqual({ name: "examples" });
  });

  it("extracts project and file ids", () => {
    expect(matchRoute("/p/abc")).toEqual({ name: "project", projectId: "abc", fileId: null });
    expect(matchRoute("/p/abc/f/def")).toEqual({ name: "project", projectId: "abc", fileId: "def" });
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
