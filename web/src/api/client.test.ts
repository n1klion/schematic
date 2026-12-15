import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./client";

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
