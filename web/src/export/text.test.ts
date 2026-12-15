import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Schema } from "../model";
import { diagnosticsNotice, engineSupport, fetchServerExport, fromWasm, serverExportUrl } from "./text";

const withEngines = (...engines: string[]) => ({ databases: engines.map((engine) => ({ name: engine, engine, note: null })) }) as unknown as Schema;

describe("engineSupport", () => {
  it("offers SQL for Postgres and ClickHouse, Mongoose for MongoDB", () => {
    expect(engineSupport(withEngines("postgres"))).toEqual({ sql: true, mongoose: false });
    expect(engineSupport(withEngines("clickhouse"))).toEqual({ sql: true, mongoose: false });
    expect(engineSupport(withEngines("mongodb"))).toEqual({ sql: false, mongoose: true });
    expect(engineSupport(withEngines("mongodb", "postgres"))).toEqual({ sql: true, mongoose: true });
    expect(engineSupport(null)).toEqual({ sql: false, mongoose: false });
  });
});

describe("serverExportUrl", () => {
  it("passes the format and file, and the revision only for a revision", () => {
    expect(serverExportUrl("p1", "sql", { path: "db/a b.schm", revision: null })).toBe("/api/projects/p1/export?format=sql&path=db%2Fa+b.schm");
    expect(serverExportUrl("p1", "mongoose", { path: "a.schm", revision: 3 })).toBe("/api/projects/p1/export?format=mongoose&path=a.schm&revision=3");
  });
});

describe("fetchServerExport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the text and the diagnostic counts of the headers", async () => {
    const fetchMock = vi.fn(async () => new Response("CREATE TABLE t();", { headers: { "X-Schematic-Errors": "2", "X-Schematic-Warnings": "1" } }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await fetchServerExport("p1", "sql", { path: "a.schm", revision: 2 });
    expect(r).toEqual({ text: "CREATE TABLE t();", errors: 2, warnings: 1 });
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/export?format=sql&path=a.schm&revision=2", expect.objectContaining({ credentials: "same-origin" }));
  });

  it("counts a missing header as zero", async () => {
    vi.stubGlobal("fetch", async () => new Response("x"));
    expect(await fetchServerExport("p1", "sql", { path: "a", revision: null })).toEqual({ text: "x", errors: 0, warnings: 0 });
  });

  it("turns an error response into an ApiError with the server's message", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "bad_request", message: "no such database" } }), { status: 400 }));
    const e = await fetchServerExport("p1", "sql", { path: "a", revision: null }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 400, code: "bad_request", message: "no such database" });
  });
});

describe("fromWasm", () => {
  const d = (severity: "error" | "warning") => ({ severity, code: "x", message: "m", span: { start: 0, end: 0 }, line: 1, col: 1 });

  it("counts diagnostics by severity", () => {
    expect(fromWasm({ output: "ok", diagnostics: [d("error"), d("warning"), d("warning")], error: null })).toEqual({ text: "ok", errors: 1, warnings: 2 });
  });

  it("throws the export's error when there is no output", () => {
    expect(() => fromWasm({ output: null, diagnostics: [], error: "no such database" })).toThrow("no such database");
  });
});

describe("diagnosticsNotice", () => {
  it("is silent for a clean export", () => {
    expect(diagnosticsNotice({ text: "", errors: 0, warnings: 0 })).toBeNull();
  });

  it("mentions errors and warnings", () => {
    expect(diagnosticsNotice({ text: "", errors: 1, warnings: 3 })!.title).toBe("Exported with 1 error and 3 warnings in the schema");
    expect(diagnosticsNotice({ text: "", errors: 0, warnings: 1 })!.description).toMatch(/complete/);
    expect(diagnosticsNotice({ text: "", errors: 2, warnings: 0 })!.description).toMatch(/left out/);
  });
});
