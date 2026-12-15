import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { initSync } from "../wasm/pkg/schematic_wasm.js";
import type { Schema } from "../model";
import { createHandlers } from "./handlers";

const load = (h: ReturnType<typeof createHandlers>, text: string) =>
  JSON.parse(h.load({ text }).modelJson) as Schema;

const example = (name: string) => readFileSync(new URL(`../../../spec/examples/${name}.schm`, import.meta.url), "utf8");

beforeAll(() => {
  initSync({ module: readFileSync(new URL("../wasm/pkg/schematic_wasm_bg.wasm", import.meta.url)) });
});

describe("worker handlers", () => {
  it("loads a schema with positions for every table", () => {
    const h = createHandlers();
    const schema = load(h, example("shop-postgres"));
    expect(schema.diagnostics).toEqual([]);
    expect(schema.tables.length).toBe(14);
    const r = h.place({ layout: "", diagram: "", sizes: undefined });
    expect(r.tables.length).toBe(14);
    expect(r.positions.length).toBe(r.tables.length * 2);
  });

  it("parses a second text without replacing the loaded schema", () => {
    const h = createHandlers();
    const first = load(h, example("shop-postgres"));
    const other = JSON.parse(h.parse({ text: example("shop-mongo") }).modelJson) as Schema;
    expect(other.tables.length).not.toBe(first.tables.length);
    expect(h.place({ layout: "", diagram: "", sizes: undefined }).tables.length).toBe(first.tables.length);
  });

  it("falls back to the main diagram for unknown names", () => {
    const h = createHandlers();
    const schema = load(h, example("shop-mongo"));
    const r = h.place({ layout: "", diagram: "nope", sizes: undefined });
    expect(r.diagram).toBe("");
    expect(r.tables.length).toBe(schema.tables.length);
  });

  it("uses a named diagram", () => {
    const h = createHandlers();
    const schema = load(h, example("shop-mongo"));
    const r = h.place({ layout: "", diagram: "Catalog", sizes: new Float64Array(schema.tables.length * 2).fill(200) });
    expect(r.diagram).toBe("Catalog");
    expect(r.tables.length).toBeGreaterThan(0);
    expect(r.tables.length).toBeLessThan(schema.tables.length);
  });

  it("reports diagnostics instead of throwing", () => {
    const h = createHandlers();
    const schema = load(h, "postgres db { table t { id int [pk]\n x int [ref: > nope.id] } }");
    expect(schema.diagnostics.some((d) => d.code === "unresolved")).toBe(true);
  });

  it("arranges after load and formats text", () => {
    const h = createHandlers();
    expect(() => h.arrange({ diagram: "", style: "pipeline", scope: "all", sizes: undefined })).toThrow();
    h.load({ text: example("analytics") });
    const r = h.place({ layout: "", diagram: "", sizes: undefined });
    expect(h.arrange({ diagram: "", style: "pipeline", scope: "all", sizes: undefined }).positions.length).toBe(r.tables.length * 2);
    expect(h.format({ text: "postgres db {\ntable t {\nid int\n}\n}" }).text).toContain("  table t {");
  });

  it("arranges all tables in every style with measured sizes", () => {
    const h = createHandlers();
    const schema = load(h, example("shop-postgres"));
    const n = schema.tables.length;
    const wide = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) wide.set([600, 120], i * 2);
    for (const style of ["left_to_right", "pipeline", "compact"] as const) {
      const estimated = h.arrange({ diagram: "", style, scope: "all" }).positions;
      const measured = h.arrange({ diagram: "", style, scope: "all", sizes: wide }).positions;
      expect(estimated.length).toBe(n * 2);
      expect(Array.from(measured)).not.toEqual(Array.from(estimated));
      // 600 px wide cards never overlap in x and y at once.
      for (let a = 0; a < n; a++) {
        for (let b = a + 1; b < n; b++) {
          const apart = Math.abs(measured[a * 2]! - measured[b * 2]!) >= 600 || Math.abs(measured[a * 2 + 1]! - measured[b * 2 + 1]!) >= 120;
          expect(apart, `${style}: ${a} and ${b}`).toBe(true);
        }
      }
    }
  });

  it("arranges only the selection and keeps the other tables", () => {
    const h = createHandlers();
    load(h, example("shop-postgres"));
    const placed = h.place({ layout: "", diagram: "", sizes: undefined });
    const selection = Uint32Array.from([placed.tables[1]!, placed.tables[2]!, placed.tables[5]!]);
    const r = h.arrange({ diagram: "", style: "compact", scope: "selection", selection, positions: placed.positions });
    expect(r.positions.length).toBe(placed.positions.length);
    const picked = new Set(Array.from(selection));
    placed.tables.forEach((t, slot) => {
      if (picked.has(t)) return;
      expect([r.positions[slot * 2], r.positions[slot * 2 + 1]], `table ${t}`).toEqual([placed.positions[slot * 2], placed.positions[slot * 2 + 1]]);
    });
    expect(Array.from(r.positions)).not.toEqual(Array.from(placed.positions));
  });

  it("arranges the shown sub-diagram only", () => {
    const h = createHandlers();
    load(h, example("shop-mongo"));
    const sub = h.place({ layout: "", diagram: "Catalog", sizes: undefined });
    expect(h.arrange({ diagram: "Catalog", style: "pipeline", scope: "all" }).positions.length).toBe(sub.tables.length * 2);
    const some = Uint32Array.from([sub.tables[0]!, sub.tables[1]!]);
    expect(h.arrange({ diagram: "Catalog", style: "pipeline", scope: "selection", selection: some, positions: sub.positions }).positions.length).toBe(
      sub.tables.length * 2,
    );
    expect(() => h.arrange({ diagram: "Nope", style: "pipeline", scope: "all" })).toThrow(/no diagram/);
  });

  it("rejects a selection arrange without its inputs or with a table outside the diagram", () => {
    const h = createHandlers();
    load(h, example("shop-mongo"));
    const sub = h.place({ layout: "", diagram: "Catalog", sizes: undefined });
    expect(() => h.arrange({ diagram: "", style: "compact", scope: "selection" })).toThrow(/selection/);
    const outside = Uint32Array.from([99]);
    expect(() => h.arrange({ diagram: "Catalog", style: "compact", scope: "selection", selection: outside, positions: sub.positions })).toThrow(/not in diagram/);
  });

  it("stores the arrange style with the positions", () => {
    const h = createHandlers();
    load(h, example("shop-postgres"));
    const placed = h.place({ layout: "", diagram: "", sizes: undefined });
    const { layout } = h.store({ layout: "", diagram: "", positions: placed.positions, style: "pipeline" });
    expect(JSON.parse(layout).diagrams[""].style).toBe("pipeline");
    // Without a style the stored one stays.
    const again = h.store({ layout, diagram: "", positions: placed.positions });
    expect(JSON.parse(again.layout).diagrams[""].style).toBe("pipeline");
  });

  it("stores positions so that place returns them again", () => {
    const h = createHandlers();
    load(h, example("shop-postgres"));
    const placed = h.place({ layout: "", diagram: "", sizes: undefined });
    const moved = placed.positions.map((v, i) => v + (i % 2 === 0 ? 40 : -15));
    const { layout } = h.store({ layout: "", diagram: placed.diagram, positions: moved });
    const again = h.place({ layout, diagram: placed.diagram, sizes: undefined });
    expect(Array.from(again.tables)).toEqual(Array.from(placed.tables));
    expect(Array.from(again.positions)).toEqual(Array.from(moved));
  });

  it("exports SQL for Postgres and Mongoose schemas for MongoDB", () => {
    const h = createHandlers();
    const sql = h.exportText({ text: example("shop-postgres"), format: "sql" });
    expect(sql.error).toBeNull();
    expect(sql.output).toContain("CREATE TABLE");
    const mongoose = h.exportText({ text: example("shop-mongo"), format: "mongoose" });
    expect(mongoose.error).toBeNull();
    expect(mongoose.output).toContain("mongoose");
    expect(mongoose.diagnostics).toEqual([]);
  });

  it("reports an export that cannot run instead of throwing", () => {
    const h = createHandlers();
    const r = h.exportText({ text: example("shop-postgres"), format: "mongoose" });
    expect(r.output ?? "").not.toContain("CREATE TABLE");
    const missing = h.exportText({ text: example("shop-postgres"), format: "sql", db: "nope" });
    expect(missing.output).toBeNull();
    expect(missing.error).toMatch(/nope/);
  });
});
