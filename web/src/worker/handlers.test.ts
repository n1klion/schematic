import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { initSync } from "../wasm/pkg/schematic_wasm.js";
import { createHandlers } from "./handlers";

const example = (name: string) => readFileSync(new URL(`../../../spec/examples/${name}.schm`, import.meta.url), "utf8");

beforeAll(() => {
  initSync({ module: readFileSync(new URL("../wasm/pkg/schematic_wasm_bg.wasm", import.meta.url)) });
});

describe("worker handlers", () => {
  it("loads a schema with positions for every table", () => {
    const h = createHandlers();
    const r = h.load({ text: example("shop-postgres"), layout: "", diagram: "" });
    expect(r.schema.diagnostics).toEqual([]);
    expect(r.schema.tables.length).toBe(14);
    expect(r.tables.length).toBe(14);
    expect(r.positions.length).toBe(r.tables.length * 2);
  });

  it("falls back to the main diagram for unknown names", () => {
    const h = createHandlers();
    const r = h.load({ text: example("shop-mongo"), layout: "", diagram: "nope" });
    expect(r.tables.length).toBe(r.schema.tables.length);
  });

  it("uses a named diagram", () => {
    const h = createHandlers();
    const r = h.load({ text: example("shop-mongo"), layout: "", diagram: "Catalog" });
    expect(r.tables.length).toBeGreaterThan(0);
    expect(r.tables.length).toBeLessThan(r.schema.tables.length);
  });

  it("reports diagnostics instead of throwing", () => {
    const h = createHandlers();
    const r = h.load({ text: "postgres db { table t { id int [pk]\n x int [ref: > nope.id] } }", layout: "", diagram: "" });
    expect(r.schema.diagnostics.some((d) => d.code === "unresolved")).toBe(true);
  });

  it("arranges after load and formats text", () => {
    const h = createHandlers();
    expect(() => h.arrange({ diagram: "", style: "pipeline", sizes: undefined })).toThrow();
    const r = h.load({ text: example("analytics"), layout: "", diagram: "" });
    expect(h.arrange({ diagram: "", style: "pipeline", sizes: undefined }).positions.length).toBe(r.tables.length * 2);
    expect(h.format({ text: "postgres db {\ntable t {\nid int\n}\n}" }).text).toContain("  table t {");
  });
});
