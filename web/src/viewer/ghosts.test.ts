import { describe, expect, it } from "vitest";
import type { Column, Endpoint, Ref, Schema, Table } from "../model";
import { placeGhosts, storedPositions, withGhosts } from "./ghosts";

const col = (name: string): Column => ({
  name,
  ty: { text: "int", name: "int", array_dims: 0 },
  pk: false,
  not_null: false,
  unique: false,
  increment: false,
  default: null,
  note: null,
  fk: false,
  embed: 3,
  enum_type: 1,
  options: [],
  span: { start: 5, end: 9 },
});
const table = (id: string, cols: string[], database = 0): Table => ({
  id,
  database,
  kind: "table",
  schema: null,
  name: id,
  columns: cols.map(col),
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner: [0, 0],
  options: [],
  span: { start: 10, end: 99 },
});
const ep = (table: number, columns: number[]): Endpoint => ({ table, columns, cardinality: "many" });
const ref = (from: Endpoint, to: Endpoint): Ref => ({ kind: "reference", name: null, from, to, on_delete: null, on_update: null, color: null, note: null, cross_database: false, optional: false });
const schemaOf = (tables: Table[], refs: Ref[] = [], databases: Schema["databases"] = [{ name: "db", engine: "postgres", note: null }]): Schema => ({
  project: null,
  databases,
  tables,
  refs,
  enums: [],
  groups: [],
  diagrams: [],
  diagnostics: [],
});

describe("withGhosts", () => {
  const base = schemaOf(
    [table("users", ["id"]), table("orders", ["id", "user_id"]), table("old", ["id", "order_id"])],
    [ref(ep(1, [1]), ep(0, [0])), ref(ep(2, [1]), ep(1, [0])), ref(ep(1, [1]), ep(0, [0]))],
  );
  const next = schemaOf([table("orders", ["user_id", "id"]), table("users", ["id"])]);

  it("appends the named tables without spans or links, keeping the real tables first", () => {
    const m = withGhosts(next, base, ["old"]);
    expect(m.first).toBe(2);
    expect(m.ids).toEqual(["old"]);
    const g = m.schema.tables[2]!;
    expect(g.id).toBe("old");
    expect(g.span).toEqual({ start: 0, end: 0 });
    expect(g.owner).toBeNull();
    expect(g.columns.every((c) => c.embed === null && c.enum_type === null && c.span === undefined)).toBe(true);
    expect(next.tables.length).toBe(2); // the input is untouched
  });

  it("keeps only the base refs of ghosts whose other end exists, re-indexed by id and column name", () => {
    const m = withGhosts(next, base, ["old"]);
    expect(m.schema.refs).toHaveLength(1);
    const r = m.schema.refs[0]!;
    expect(r.from).toMatchObject({ table: 2, columns: [1] }); // old.order_id
    expect(r.to).toMatchObject({ table: 0, columns: [1] }); // orders.id moved to index 1 in the new text
  });

  it("maps the database of a ghost, appending it when the schema lacks it", () => {
    const b = schemaOf([table("t", ["id"], 1)], [], [
      { name: "db", engine: "postgres", note: null },
      { name: "docs", engine: "mongodb", note: null },
    ]);
    const m = withGhosts(next, b, ["t"]);
    expect(m.schema.databases.map((d) => d.name)).toEqual(["db", "docs"]);
    expect(m.schema.tables[2]!.database).toBe(1);
  });

  it("returns the schema itself when nothing is removed", () => {
    expect(withGhosts(next, base, []).schema).toBe(next);
  });
});

describe("placeGhosts", () => {
  const layout = JSON.stringify({ version: 1, diagrams: { "": { tables: { gone: { x: 500, y: 40 }, near: { x: 10, y: 10 } } } } });

  it("reads stored main-diagram positions and survives garbage", () => {
    expect(storedPositions(layout).get("gone")).toEqual({ x: 500, y: 40 });
    expect(storedPositions("not json").size).toBe(0);
    expect(storedPositions("").size).toBe(0);
  });

  it("uses the stored position when free and stacks otherwise", () => {
    // One shown table at (0, 0), 100 x 100.
    const out = placeGhosts(["gone", "near", "nolayout"], [160, 50, 160, 50, 160, 50], layout, [0, 0], [100, 100]);
    expect([out[0], out[1]]).toEqual([500, 40]);
    // "near" overlaps the shown table and "nolayout" has no position: stacked right of the table, from its top.
    expect([out[2], out[3]]).toEqual([160, 0]);
    expect(out[4]).toBe(160);
    expect(out[5]).toBe(50 + 30);
  });

  it("works with no shown tables", () => {
    const out = placeGhosts(["a"], [160, 50], "", [], []);
    expect([out[0], out[1]]).toEqual([60, 0]);
  });
});
