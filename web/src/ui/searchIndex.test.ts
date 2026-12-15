import { describe, expect, it } from "vitest";
import type { Column, Schema, Table } from "../model";
import { buildSearchIndex, searchTables } from "./searchIndex";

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
  embed: null,
  enum_type: null,
  options: [],
});

const table = (name: string, columns: string[], schema: string | null = null): Table => ({
  id: name,
  database: 0,
  kind: "table",
  schema,
  name,
  columns: columns.map(col),
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner: null,
  options: [],
  span: { start: 0, end: 0 },
});

const schemaOf = (tables: Table[]): Schema => ({
  project: null,
  databases: [{ name: "db", engine: "postgres", note: null }],
  tables,
  refs: [],
  enums: [],
  groups: [],
  diagrams: [],
  diagnostics: [],
});

const s = schemaOf([
  table("order_items", ["id", "order_id", "sku"]),
  table("orders", ["id", "customer_id"]),
  table("customers", ["id", "Email", "order_count"]),
  table("users", ["id"], "Auth"),
]);
const index = buildSearchIndex(s);

describe("searchTables", () => {
  it("is case-insensitive and ranks prefix, then name, then column-only matches", () => {
    const r = searchTables(index, "ORDER");
    expect(r.hits.map((h) => h.table)).toEqual([0, 1, 2]); // order_items, orders (prefix); customers (column only)
    expect(r.hits.map((h) => h.byName)).toEqual([true, true, false]);
    expect(r.hits[0]!.columns).toEqual([1]);
    expect(r.hits[2]!.columns).toEqual([2]);
    expect(r.total).toBe(3);
  });

  it("matches column names and the schema-qualified name", () => {
    expect(searchTables(index, "email").hits).toEqual([{ table: 2, columns: [1], byName: false }]);
    expect(searchTables(index, "auth.us").hits.map((h) => h.table)).toEqual([3]);
  });

  it("matches nothing for an empty query", () => {
    expect(searchTables(index, "  ")).toEqual({ hits: [], total: 0 });
  });

  it("restricts to the given tables", () => {
    expect(searchTables(index, "id", [1, 3]).hits.map((h) => h.table)).toEqual([1, 3]);
  });

  it("caps the hits but reports the total", () => {
    const big = schemaOf(Array.from({ length: 1000 }, (_, i) => table(`t${i}`, ["a", "b"])));
    const r = searchTables(buildSearchIndex(big), "t", undefined, 200);
    expect(r.hits.length).toBe(200);
    expect(r.total).toBe(1000);
  });

  it("stays fast on a large schema", () => {
    const names = Array.from({ length: 20 }, (_, i) => `column_${i}`);
    const big = schemaOf(Array.from({ length: 3668 }, (_, i) => table(`table_${i}`, names)));
    const idx = buildSearchIndex(big);
    const t0 = performance.now();
    const r = searchTables(idx, "umn_1");
    expect(performance.now() - t0).toBeLessThan(200);
    expect(r.total).toBe(3668);
  });
});
