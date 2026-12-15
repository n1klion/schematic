import { describe, expect, it } from "vitest";
import {
  emptyForm,
  formScopes,
  maskedToken,
  projectsLabel,
  scopesLabel,
  tokenRequest,
  tokenSnippet,
  tokenStatus,
  validateTokenForm,
} from "./tokenForm";

describe("validateTokenForm", () => {
  it("needs a name of 1 to 100 characters", () => {
    expect(validateTokenForm(emptyForm())).toMatch(/name/);
    expect(validateTokenForm({ ...emptyForm(), name: "   " })).toMatch(/name/);
    expect(validateTokenForm({ ...emptyForm(), name: "Claude Code" })).toBeNull();
    expect(validateTokenForm({ ...emptyForm(), name: "x".repeat(100) })).toBeNull();
    expect(validateTokenForm({ ...emptyForm(), name: "x".repeat(101) })).toMatch(/at most 100/);
  });

  it("needs a project when not all projects are allowed", () => {
    const f = { ...emptyForm(), name: "a", allProjects: false };
    expect(validateTokenForm(f)).toMatch(/project/);
    expect(validateTokenForm({ ...f, projectIds: ["p1"] })).toBeNull();
  });
});

describe("tokenRequest", () => {
  it("is read only by default, for all projects, without expiry", () => {
    expect(tokenRequest({ ...emptyForm(), name: "  Claude Code " })).toEqual({ name: "Claude Code", scopes: ["read"] });
  });

  it("adds the scopes, the projects and the expiry", () => {
    const f = { ...emptyForm(), name: "a", comment: true, allProjects: false, projectIds: ["p1", "p2"], expiry: "30" as const };
    expect(tokenRequest(f)).toEqual({ name: "a", scopes: ["read", "comment"], project_ids: ["p1", "p2"], expires_in_days: 30 });
  });

  it("lets write include comment", () => {
    expect(formScopes({ comment: false, write: true })).toEqual(["read", "comment", "write"]);
    expect(formScopes({ comment: true, write: true })).toEqual(["read", "comment", "write"]);
    expect(formScopes({ comment: true, write: false })).toEqual(["read", "comment"]);
  });

  it("sends no project ids for all projects even when some were ticked", () => {
    const f = { ...emptyForm(), name: "a", projectIds: ["p1"] };
    expect(tokenRequest(f)).not.toHaveProperty("project_ids");
  });
});

describe("list helpers", () => {
  it("masks the token with its prefix", () => {
    expect(maskedToken("abcd1234")).toBe("sch_abcd1234…");
  });

  it("tells active, expired and revoked tokens apart", () => {
    const now = Date.parse("2026-06-15T12:00:00Z");
    expect(tokenStatus({ revoked: false, expires_at: null }, now)).toBe("active");
    expect(tokenStatus({ revoked: false, expires_at: "2026-06-16T00:00:00Z" }, now)).toBe("active");
    expect(tokenStatus({ revoked: false, expires_at: "2026-06-15T11:00:00Z" }, now)).toBe("expired");
    expect(tokenStatus({ revoked: true, expires_at: null }, now)).toBe("revoked");
  });

  it("describes scopes and projects", () => {
    expect(scopesLabel(["read", "comment"])).toBe("read, comment");
    expect(projectsLabel({ projects: null })).toBe("All projects");
    expect(projectsLabel({ projects: [{ id: "1", name: "Shop" }, { id: "2", name: "CRM" }] })).toBe("Shop, CRM");
  });

  it("builds the shell snippet", () => {
    const s = tokenSnippet("sch_abc", "https://schematic.example");
    expect(s).toBe('export SCHEMATIC_TOKEN=sch_abc\ncurl -H "Authorization: Bearer $SCHEMATIC_TOKEN" https://schematic.example/api/projects');
  });
});
