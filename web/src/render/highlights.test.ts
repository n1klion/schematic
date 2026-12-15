import { describe, expect, it } from "vitest";
import type { Column, Schema, Table } from "../model";
import { classifyTables, countMarks, removedIds } from "./highlights";

const col = (name: string, ty = "int", extra: Partial<Column> = {}): Column => ({
  name,
  ty: { text: ty, name: ty, array_dims: 0 },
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
  ...extra,
});

const table = (id: string, columns: Column[], extra: Partial<Table> = {}): Table => ({
  id,
  database: 0,
  kind: "table",
  schema: null,
  name: id,
  columns,
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner: null,
  options: [],
  span: { start: 0, end: 0 },
  ...extra,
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

describe("classifyTables", () => {
  const base = schemaOf([
    table("same", [col("id", "int", { pk: true })]),
    table("gone", [col("id")]),
    table("users", [col("id"), col("email", "text"), col("legacy")]),
  ]);

  it("marks added, removed and unchanged tables by id", () => {
    const next = schemaOf([
      table("same", [col("id", "int", { pk: true })]),
      table("fresh", [col("id")]),
      table("users", [col("id"), col("email", "text"), col("legacy")]),
    ]);
    const h = classifyTables(base, next);
    expect(h.get("fresh")?.mark).toBe("added");
    expect(h.get("gone")?.mark).toBe("removed");
    expect(h.has("same")).toBe(false);
    expect(h.has("users")).toBe(false);
    expect(countMarks(h)).toEqual({ added: 1, modified: 0, removed: 1 });
    expect(removedIds(base, h)).toEqual(["gone"]);
  });

  it("marks added and changed columns by name and type", () => {
    const next = schemaOf([
      table("same", [col("id", "int", { pk: true })]),
      table("gone", [col("id")]),
      table("users", [col("id"), col("email", "varchar(200)"), col("age")]),
    ]);
    const u = classifyTables(base, next).get("users")!;
    expect(u.mark).toBe("modified");
    expect([...u.columns]).toEqual([
      ["email", "changed"],
      ["age", "added"],
    ]);
    expect(u.removedColumns).toEqual(["legacy"]);
  });

  it("sees a changed constraint or default, but not a note", () => {
    const next = schemaOf([
      table("same", [col("id", "int", { pk: true, not_null: true })]),
      table("gone", [col("id", "int", { note: "ignored" })]),
      table("users", base.tables[2]!.columns),
    ]);
    const h = classifyTables(base, next);
    expect(h.get("same")?.columns.get("id")).toBe("changed");
    expect(h.has("gone")).toBe(false);
  });

  it("marks a table with only attribute changes as modified without column marks", () => {
    const next = schemaOf([
      ...base.tables.slice(0, 2),
      table("users", base.tables[2]!.columns, { note: "now documented" }),
    ]);
    const u = classifyTables(base, next).get("users")!;
    expect(u.mark).toBe("modified");
    expect(u.columns.size).toBe(0);
  });

  it("treats a missing base as all added and an empty next as all removed", () => {
    expect(countMarks(classifyTables(null, base))).toEqual({
      added: 3,
      modified: 0,
      removed: 0,
    });
    expect(countMarks(classifyTables(base, schemaOf([])))).toEqual({
      added: 0,
      modified: 0,
      removed: 3,
    });
  });
});

describe("classifyTables with indexes", () => {
  const idx = (start: number) =>
    // Runtime indexes carry source spans (not in the TS type).
    ({
      columns: [
        {
          expr: "a",
          is_expression: false,
          order: null,
          span: { start, end: start + 1 },
        },
      ],
      pk: true,
      unique: false,
      name: null,
      kind: null,
      note: null,
      span: { start, end: start + 5 },
    }) as unknown as Table["indexes"][number];

  it("ignores index spans that moved because text above changed", () => {
    const base = schemaOf([table("t", [col("a")], { indexes: [idx(10)] })]);
    const next = schemaOf([table("t", [col("a")], { indexes: [idx(90)] })]);
    expect(classifyTables(base, next).size).toBe(0);
  });

  it("marks a table whose index changed", () => {
    const base = schemaOf([table("t", [col("a")], { indexes: [idx(10)] })]);
    const changed = { ...idx(10), unique: true };
    const next = schemaOf([table("t", [col("a")], { indexes: [changed] })]);
    expect(classifyTables(base, next).get("t")?.mark).toBe("modified");
  });
});
