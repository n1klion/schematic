import { describe, expect, it } from "vitest";
import { authorLabel } from "./agent";

describe("authorLabel", () => {
  it("is the person's name without an agent", () => {
    expect(authorLabel("Dev User", null)).toBe("Dev User");
    expect(authorLabel("Dev User", undefined)).toBe("Dev User");
  });

  it("names the agent and its person", () => {
    expect(authorLabel("Dev User", { token_id: "t1", name: "Claude Code" })).toBe("Claude Code (agent of Dev User)");
  });

  it("falls back for a deleted user", () => {
    expect(authorLabel(null, null)).toBe("unknown");
    expect(authorLabel(undefined, null, "deleted user")).toBe("deleted user");
    expect(authorLabel(null, { token_id: "t1", name: "Bot" }, "deleted user")).toBe("Bot (agent of deleted user)");
  });
});
