import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./client";
import { saveFile } from "./projects";
import { setShareToken } from "./shareToken";

function mockFetch(status: number, body: string) {
  const fn = vi.fn(async () => new Response(status === 204 ? null : body, { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("parses the server's error envelope", async () => {
    mockFetch(401, JSON.stringify({ error: { code: "unauthorized", message: "invalid email or password" } }));
    const err = await api("POST", "/api/auth/login", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: "unauthorized", message: "invalid email or password" });
  });

  it("falls back when the error body is not the envelope", async () => {
    mockFetch(502, "<html>Bad Gateway</html>");
    const err = await api("GET", "/api/auth/me").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, code: "unknown" });
  });

  it("sends JSON with same-origin credentials and returns the body", async () => {
    const fn = mockFetch(201, JSON.stringify({ user: { id: "1" } }));
    const res = await api<{ user: { id: string } }>("POST", "/api/auth/signup", { a: 1 });
    expect(res.user.id).toBe("1");
    expect(fn).toHaveBeenCalledWith("/api/auth/signup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    });
  });

  it("resolves to undefined for 204", async () => {
    mockFetch(204, "");
    await expect(api("POST", "/api/auth/logout")).resolves.toBeUndefined();
  });
});

describe("share tokens and conflicts", () => {
  it("sends X-Share-Token under /api/projects/:id when a token is remembered", async () => {
    setShareToken("p1", "tok-1");
    const fn = mockFetch(200, "[]");
    await api("GET", "/api/projects/p1/files");
    expect(fn).toHaveBeenLastCalledWith("/api/projects/p1/files", expect.objectContaining({ headers: { "X-Share-Token": "tok-1" } }));
    await api("PUT", "/api/projects/p1/files/f1", { layout: "" });
    expect(fn).toHaveBeenLastCalledWith(
      "/api/projects/p1/files/f1",
      expect.objectContaining({ headers: { "Content-Type": "application/json", "X-Share-Token": "tok-1" } }),
    );
  });

  it("does not send it for other projects or other paths", async () => {
    setShareToken("p1", "tok-1");
    const fn = mockFetch(200, "[]");
    await api("GET", "/api/projects/p2/files");
    await api("GET", "/api/projects");
    await api("GET", "/api/share/tok-1");
    for (const call of fn.mock.calls as unknown as [string, { headers?: object }][]) expect(call[1].headers).toBeUndefined();
  });

  it("exposes current_version of a stale base_version", async () => {
    mockFetch(409, JSON.stringify({ error: { code: "conflict", message: "stale", current_version: 4 } }));
    const err = await saveFile("p9", "f1", { layout: "", base_version: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "conflict", currentVersion: 4 });
  });

  it("passes keepalive through", async () => {
    const fn = mockFetch(200, JSON.stringify({ version: 2, updated_at: "", diagnostics: null }));
    await saveFile("p9", "f1", { layout: "{}", base_version: 1 }, { keepalive: true });
    expect(fn).toHaveBeenLastCalledWith("/api/projects/p9/files/f1", expect.objectContaining({ method: "PUT", keepalive: true }));
  });
});
