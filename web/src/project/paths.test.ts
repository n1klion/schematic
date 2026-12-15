import { describe, expect, it } from "vitest";
import { validatePath } from "./paths";

describe("validatePath", () => {
  it("accepts good paths", () => {
    expect(validatePath("schema.schm")).toBeNull();
    expect(validatePath("billing/tables.schm")).toBeNull();
  });
  it("rejects bad ones", () => {
    for (const p of ["", "a.txt", "/a.schm", "a//b.schm", "a/../b.schm", "a\\b.schm", "a\n.schm", "x".repeat(200) + ".schm"]) {
      expect(validatePath(p), p).not.toBeNull();
    }
  });
});
