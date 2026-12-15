import { describe, expect, it } from "vitest";
import type { Cardinality, Column, Endpoint, Ref, Schema, Table, TableKind } from "../model";
import { childOf, columnsText, describeFor, describeRef, endpointText, parentOf, refKind, tableLabel } from "./describe";
import { formatValue } from "./format";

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

const table = (name: string, columns: string[], extra: Partial<Table> = {}): Table => ({
  id: name,
  database: 0,
  kind: "table" as TableKind,
  schema: null,
  name,
  columns: columns.map(col),
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner: null,
  options: [],
  span: { start: 0, end: 0 },
  ...extra,
});

const end = (t: number, columns: number[], cardinality: Cardinality): Endpoint => ({ table: t, columns, cardinality });

const ref = (from: Endpoint, to: Endpoint, extra: Partial<Ref> = {}): Ref => ({
  kind: "reference",
  name: null,
  from,
  to,
  on_delete: null,
  on_update: null,
  color: null,
  note: null,
  cross_database: false,
  optional: false,
  ...extra,
});

const schemaOf = (tables: Table[], refs: Ref[]): Schema => ({
  project: null,
  databases: [{ name: "db", engine: "postgres", note: null }],
  tables,
  refs,
  enums: [],
  groups: [],
  diagrams: [],
  diagnostics: [],
});

const tables = [
  table("orders", ["id", "customer_id", "region", "shop"]), // 0
  table("customers", ["id", "region", "shop"]), // 1
  table("profiles", ["id", "user_id"]), // 2
  table("tags", ["id"]), // 3
  table("items", ["id"], { kind: "embed" }), // 4
  table("v_daily", ["day"], { kind: "materialized_view" }), // 5
  table("events", ["ts"]), // 6
  table("users", ["id"], { schema: "auth" }), // 7
];

describe("child / parent", () => {
  it("mirrors Ref::child and Ref::parent", () => {
    const one = end(1, [0], "one");
    const many = end(0, [1], "many");
    expect(childOf(ref(many, one))).toBe(many);
    expect(parentOf(ref(many, one))).toBe(one);
    expect(childOf(ref(one, many))).toBe(many);
    expect(parentOf(ref(one, many))).toBe(one);
    expect(childOf(ref(one, end(2, [1], "one"))).table).toBe(1); // one-to-one: from holds the key
  });
});

describe("names", () => {
  it("qualifies names with the schema and lists columns", () => {
    const s = schemaOf(tables, []);
    expect(tableLabel(s.tables[7])).toBe("auth.users");
    expect(tableLabel(s.tables[0])).toBe("orders");
    expect(endpointText(s, end(0, [1], "many"))).toBe("orders.customer_id");
    expect(endpointText(s, end(0, [2, 3], "many"))).toBe("orders.(region, shop)");
    expect(endpointText(s, end(0, [], "many"))).toBe("orders");
    expect(columnsText(s, end(7, [], "one"))).toBe("");
  });
});

describe("describeRef", () => {
  it("many-to-one, with the linking columns", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(0, [1], "many"), end(1, [0], "one"));
    expect(describeRef(s, r)).toBe(
      "Each orders row belongs to one customers row; a customers row can have many orders rows. Linked by orders.customer_id → customers.id.",
    );
    expect(describeRef(s, r, false)).toBe("Each orders row belongs to one customers row; a customers row can have many orders rows.");
    expect(refKind(r)).toBe("many-to-one");
  });

  it("one-to-many reads the same way round", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(1, [0], "one"), end(0, [1], "many"));
    expect(describeRef(s, r, false)).toBe("Each orders row belongs to one customers row; a customers row can have many orders rows.");
    expect(refKind(r)).toBe("one-to-many");
  });

  it("optional references may belong", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(0, [1], "many"), end(1, [0], "one"), { optional: true });
    expect(describeRef(s, r, false)).toBe("Each orders row may belong to one customers row; a customers row can have many orders rows.");
  });

  it("one-to-one", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(2, [1], "one"), end(1, [0], "one"));
    expect(describeRef(s, r, false)).toBe("Each profiles row has at most one customers row.");
    expect(refKind(r)).toBe("one-to-one");
  });

  it("many-to-many", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(0, [], "many"), end(3, [], "many"));
    expect(describeRef(s, r)).toBe("orders rows relate to many tags rows.");
  });

  it("composite columns", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(0, [2, 3], "many"), end(1, [1, 2], "one"));
    expect(describeRef(s, r)).toContain("Linked by orders.(region, shop) → customers.(region, shop).");
  });

  it("schema-qualified names", () => {
    const s = schemaOf(tables, []);
    const r = ref(end(0, [1], "many"), end(7, [0], "one"));
    expect(describeRef(s, r)).toBe(
      "Each orders row belongs to one auth.users row; an auth.users row can have many orders rows. Linked by orders.customer_id → auth.users.id.",
    );
  });

  it("embedding", () => {
    const s = schemaOf(tables, []);
    expect(describeRef(s, ref(end(0, [1], "one"), end(4, [], "many"), { kind: "embedding" }))).toBe(
      "Each orders row embeds many items documents in field customer_id.",
    );
    expect(describeRef(s, ref(end(0, [1], "one"), end(4, [], "one"), { kind: "embedding", optional: true }))).toBe(
      "Each orders row may embed one items document in field customer_id.",
    );
    expect(refKind(ref(end(0, [1], "one"), end(4, [], "many"), { kind: "embedding" }))).toBe("embedded array");
  });

  it("lineage", () => {
    const s = schemaOf(tables, []);
    const into = ref(end(6, [], "one"), end(5, [], "one"), { kind: "lineage" });
    expect(describeRef(s, into)).toBe("v_daily is built from events.");
    const out = ref(end(5, [], "one"), end(6, [], "one"), { kind: "lineage" });
    expect(describeRef(s, out)).toBe("v_daily writes into events.");
    expect(refKind(into)).toBe("lineage");
  });
});

describe("describeFor", () => {
  const refs = [
    ref(end(0, [1], "many"), end(1, [0], "one")),
    ref(end(1, [0], "one"), end(1, [0], "many")), // self-reference
    ref(end(6, [], "one"), end(5, [], "one"), { kind: "lineage" }),
    ref(end(0, [1], "one"), end(4, [], "many"), { kind: "embedding" }),
  ];
  const s = schemaOf(tables, refs);

  it("describes both directions of a reference", () => {
    expect(describeFor(s, 0).filter((l) => l.ref === 0)).toEqual([
      { ref: 0, before: "belongs to one", other: 1, after: "row", via: "orders.customer_id → customers.id" },
    ]);
    expect(describeFor(s, 1).filter((l) => l.ref === 0)).toEqual([
      { ref: 0, before: "has many", other: 0, after: "rows", via: "orders.customer_id → customers.id" },
    ]);
  });

  it("lists a self-reference twice", () => {
    expect(describeFor(s, 1).filter((l) => l.ref === 1).map((l) => l.before)).toEqual(["belongs to one", "has many"]);
  });

  it("lineage and embedding", () => {
    expect(describeFor(s, 5)).toEqual([{ ref: 2, before: "is built from", other: 6, after: "", via: "" }]);
    expect(describeFor(s, 6)).toEqual([{ ref: 2, before: "feeds", other: 5, after: "", via: "" }]);
    expect(describeFor(s, 0).filter((l) => l.ref === 3)[0]!.before).toBe("embeds many");
    expect(describeFor(s, 4)).toEqual([{ ref: 3, before: "is embedded in", other: 0, after: "row", via: "" }]);
  });
});

describe("formatValue", () => {
  it("formats every kind", () => {
    expect(formatValue(null)).toBe("");
    expect(formatValue({ kind: "str", value: "x" })).toBe("'x'");
    expect(formatValue({ kind: "num", value: "42" })).toBe("42");
    expect(formatValue({ kind: "bool", value: false })).toBe("false");
    expect(formatValue({ kind: "null" })).toBe("null");
    expect(formatValue({ kind: "expr", value: "now()" })).toBe("`now()`");
    expect(formatValue({ kind: "name", value: "MergeTree" })).toBe("MergeTree");
    expect(formatValue({ kind: "flag" })).toBe("true");
    expect(
      formatValue({ kind: "list", value: [{ kind: "name", value: "a" }, { kind: "num", value: "1" }] }),
    ).toBe("(a, 1)");
  });
});

describe("documents", () => {
  const mongo: Schema = {
    ...schemaOf(
      [
        table("orders", ["id", "shipping", "items"], { kind: "collection", database: 0 }),
        table("shipping", [], { kind: "embed" }),
        table("items", [], { kind: "embed" }),
        table("coupons", ["id"], { kind: "collection" }),
      ],
      [
        ref(end(0, [1], "one"), end(1, [], "one"), { kind: "embedding" }),
        ref(end(0, [2], "one"), end(2, [], "many"), { kind: "embedding" }),
        ref(end(0, [0], "many"), end(3, [0], "one"), { optional: true }),
      ],
    ),
    databases: [{ name: "m", engine: "mongodb", note: null }],
  };

  it("says documents for collections and embeds", () => {
    expect(describeRef(mongo, mongo.refs[0]!)).toBe("Each orders document embeds one shipping document in field shipping.");
    expect(describeRef(mongo, mongo.refs[1]!)).toBe("Each orders document embeds many items documents in field items.");
    expect(describeRef(mongo, mongo.refs[2]!, false)).toBe(
      "Each orders document may belong to one coupons document; a coupons document can have many orders documents.",
    );
    expect(describeFor(mongo, 0).map((l) => `${l.before} ${l.other} ${l.after}`)).toEqual([
      "embeds one 1 document",
      "embeds many 2 documents",
      "may belong to one 3 document",
    ]);
  });
});
