import { describe, expect, it } from "vitest";
import type { Schema, Table } from "../model";
import { completeSchema, findTable, findTableOfPath, scan } from "./completion";

const span = { start: 0, end: 0 };
const col = (name: string, ty = "int") => ({ name, ty: { text: ty, name: ty, array_dims: 0 } }) as unknown as Table["columns"][number];
const table = (db: number, dbName: string, name: string, columns: string[], extra: Partial<Table> = {}): Table =>
  ({
    id: `${dbName}.${name}`,
    database: db,
    kind: "table",
    schema: null,
    name,
    columns: columns.map((c) => col(c)),
    indexes: [],
    owner: null,
    span,
    name_span: span,
    ...extra,
  }) as unknown as Table;

const schema = {
  databases: [
    { name: "main", engine: "postgres" },
    { name: "app", engine: "mongodb" },
  ],
  tables: [
    table(0, "main", "users", ["id", "email"]),
    table(0, "main", "orders", ["id", "user_id"]),
    table(1, "app", "orders", ["_id", "total"], { kind: "collection" }),
    table(1, "app", "OrderItem", ["sku"], { kind: "embed" }),
    table(0, "main", "invoices", ["id"], { schema: "billing" }),
  ],
  enums: [{ id: "main.user_status", name: "user_status", values: [] }],
} as unknown as Schema;

const labels = (text: string, explicit = false) => completeSchema(text, schema, explicit)?.options.map((o) => o.label) ?? null;

describe("scan", () => {
  it("tracks blocks, statements and settings", () => {
    const s = scan("postgres main {\n  table users {\n    id int [pk, no")!;
    expect(s.frames.map((f) => f.head)).toEqual(["postgres", "table"]);
    expect(s.frames[1]!.name).toBe("users");
    expect(s.setting).toBe(" no");
    expect(scan("// comment")).toBeNull();
    expect(scan("a b [note: 'open")).toBeNull();
    expect(scan("a /* open")).toBeNull();
  });

  it("ignores braces in strings and comments", () => {
    const s = scan("postgres d {\n // }\n note: '}'\n table t {\n")!;
    expect(s.frames.map((f) => f.head)).toEqual(["postgres", "table"]);
  });
});

describe("completion contexts", () => {
  it("offers top-level keywords", () => {
    expect(labels("po")).toEqual(["postgres", "postgresql"]);
    expect(labels("gr")).toEqual(["group"]);
  });

  it("offers database members per engine", () => {
    expect(labels("postgres main {\n  ", true)).toContain("table");
    expect(labels("postgres main {\n  ", true)).not.toContain("collection");
    expect(labels("mongodb app {\n  coll")).toEqual(["collection"]);
    expect(labels("clickhouse ev {\n  dic")).toEqual(["dictionary"]);
    expect(labels("postgres main {\n  mat")).toEqual(["materialized view"]);
  });

  it("offers table members at the start of a column line", () => {
    expect(labels("postgres main {\n table t {\n  ind")).toEqual(["indexes"]);
  });

  it("offers column setting keys inside brackets", () => {
    const l = labels("postgres main {\n table t {\n  id int [pk, no")!;
    expect(l).toEqual(["not null", "note"]);
    expect(labels("postgres main {\n table t {\n  id int [")).toContain("unique");
    expect(labels("postgres main {\n table t {\n  id int [pk, not n")).toEqual(["not null"]);
  });

  it("depends on the engine for settings", () => {
    expect(labels("clickhouse c {\n table t {\n  a String [cod")).toEqual(["codec"]);
    expect(labels("postgres c {\n table t {\n  a text [cod")).toBeNull();
    expect(labels("clickhouse c {\n table t [eng")).toEqual(["engine"]);
    expect(labels("mongodb c {\n collection t [cap")).toEqual(["capped"]);
  });

  it("completes table references after ref:", () => {
    const l = labels("postgres main {\n table t {\n  uid int [ref: > ")!;
    expect(l).toContain("users");
    // `orders` exists in two databases: qualified
    expect(l).toContain("main.orders");
    expect(l).toContain("app.orders");
    expect(l).not.toContain("orders");
    expect(labels("postgres main {\n table t {\n  uid int [ref: > us")).toEqual(["users"]);
  });

  it("offers operators after ref:", () => {
    expect(labels("postgres main {\n table t {\n  uid int [ref: ")).toEqual([">", "<", "-", "<>"]);
  });

  it("completes columns after a dot", () => {
    expect(labels("postgres main {\n table t {\n  uid int [ref: > users.")).toEqual(["id", "email"]);
    expect(labels("ref: main.orders.u")).toEqual(["user_id"]);
    expect(labels("ref: app.orders.")).toEqual(["_id", "total"]);
  });

  it("completes tables of a database and schemas", () => {
    expect(labels("ref: main.")).toEqual(["users", "orders", "billing"]);
    expect(labels("ref: main.billing.")).toEqual(["invoices"]);
  });

  it("completes inside ref blocks and groups", () => {
    expect(labels("ref {\n  users.id > main.orders.u")).toContain("user_id");
    expect(labels("group g {\n  main.us")).toEqual(["users"]);
  });

  it("offers types by engine after the column name", () => {
    expect(labels("postgres main {\n table t {\n  id big")).toEqual(["bigint", "bigserial"]);
    expect(labels("mongodb app {\n collection c {\n  id obj")).toEqual(["ObjectId", "Object"]);
    expect(labels("clickhouse c {\n table t {\n  id UInt6")).toEqual(["UInt64"]);
    expect(labels("postgres main {\n table t {\n  at timestamp with time z")).toEqual(["timestamp with time zone"]);
  });

  it("offers enums and embeds as types", () => {
    expect(labels("postgres main {\n table t {\n  st user_")).toEqual(["user_status"]);
    expect(labels("mongodb app {\n collection c {\n  items Order")).toEqual(["OrderItem"]);
  });

  it("offers nested types in ClickHouse parentheses", () => {
    expect(labels("clickhouse c {\n table t {\n  a LowCardinality(Nul")).toEqual(["Nullable"]);
  });

  it("stays silent in strings, comments and after a column type", () => {
    expect(labels("postgres main {\n table t {\n  id int [note: 'us")).toBeNull();
    expect(labels("postgres main {\n // tab")).toBeNull();
    expect(labels("postgres main {\n table t {\n  id int [pk] ")).toBeNull();
  });

  it("does not pop up on an empty word unless asked", () => {
    expect(completeSchema("postgres main {\n table t {\n  id ", schema, false)).toBeNull();
    expect(completeSchema("postgres main {\n table t {\n  id ", schema, true)?.options.length).toBeGreaterThan(10);
  });

  it("works without a model", () => {
    expect(completeSchema("ref: us", null)).toBeNull();
    expect(completeSchema("po", null)?.options.length).toBe(2);
  });
});

describe("table lookup", () => {
  it("resolves ids, local names and qualified names", () => {
    expect(findTable(schema, "main.users")?.id).toBe("main.users");
    expect(findTable(schema, "users")?.id).toBe("main.users");
    expect(findTable(schema, "orders")).toBeNull();
    expect(findTable(schema, "orders", "app")?.id).toBe("app.orders");
    expect(findTable(schema, "billing.invoices")?.id).toBe("main.invoices");
  });

  it("drops trailing column segments", () => {
    expect(findTableOfPath(schema, "main.users.email")?.id).toBe("main.users");
    expect(findTableOfPath(schema, "nope.x")).toBeNull();
  });
});
