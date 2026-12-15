import { describe, expect, it } from "vitest";
import type { Schema, Table } from "../model";
import { buildTree, flatten } from "./tree";

const table = (name: string, database: number, owner: [number, number] | null = null): Table => ({
  id: name,
  database,
  kind: "table",
  schema: null,
  name,
  columns: [],
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner,
  options: [],
  span: { start: 0, end: 0 },
});

const schema: Schema = {
  project: null,
  databases: [
    { name: "pg", engine: "postgres", note: null },
    { name: "mongo", engine: "mongodb", note: null },
  ],
  tables: [table("a", 0), table("b", 0), table("c", 0), table("docs", 1), table("meta", 1, [3, 0])],
  refs: [],
  enums: [],
  groups: [{ name: "core", color: null, note: null, tables: [2, 0] }],
  diagrams: [],
  diagnostics: [],
};

const shape = (rows: ReturnType<typeof flatten>) =>
  rows.map((r) => `${r.depth}:${r.node.kind === "table" ? schema.tables[r.node.table]!.name : r.node.label}`);

describe("buildTree", () => {
  it("lists databases, groups, then ungrouped tables, with embeds under their owner", () => {
    expect(shape(flatten(buildTree(schema, [0, 1, 2, 3, 4]), new Set()))).toEqual([
      "0:pg",
      "1:core",
      "2:c",
      "2:a",
      "1:b",
      "0:mongo",
      "1:docs",
      "2:meta",
    ]);
  });

  it("only includes tables of the diagram and counts them", () => {
    const tree = buildTree(schema, [1, 3]);
    expect(tree.map((n) => (n.kind === "db" ? [n.label, n.count] : null))).toEqual([["pg", 1], ["mongo", 1]]);
    expect(shape(flatten(tree, new Set()))).toEqual(["0:pg", "1:b", "0:mongo", "1:docs"]);
  });

  it("an embed whose owner is not in the diagram is a top-level table", () => {
    expect(shape(flatten(buildTree(schema, [4]), new Set()))).toEqual(["0:mongo", "1:meta"]);
  });

  it("skips the children of collapsed nodes", () => {
    const tree = buildTree(schema, [0, 1, 2]);
    expect(shape(flatten(tree, new Set(["d:0"])))).toEqual(["0:pg"]);
  });
});
