import { describe, expect, it } from "vitest";
import type { Count } from "../api/comments";
import type { Schema, Table } from "../model";
import { countsOfFile, resolveMarkers, totalOpen } from "./markers";

const table = (id: string, cols: string[]) => ({ id, columns: cols.map((name) => ({ name })) }) as unknown as Table;
const schema = { tables: [table("d.users", ["id", "email"]), table("d.orders", ["id"])] } as unknown as Schema;
const count = (table: string, column: string | null, open = 1, file_id: string | null = "f1"): Count => ({ file_id, table, column, open });

describe("resolveMarkers", () => {
  it("resolves tables and columns to indices and drops missing anchors", () => {
    const m = resolveMarkers(schema, [count("d.users", null), count("d.users", "email", 3), count("d.users", "gone"), count("d.nope", null), count("d.orders", "id", 0)]);
    expect(m.map((x) => [x.table, x.column, x.open])).toEqual([
      [0, null, 1],
      [0, 1, 3],
    ]);
  });
});

describe("counts", () => {
  const all = [count("a", null, 2, "f1"), count("b", "c", 1, "f2"), count("c", null, 4, null)];
  it("filters by file", () => {
    expect(countsOfFile(all, "f1")).toHaveLength(1);
    expect(countsOfFile(all, null)).toEqual([]);
  });
  it("sums open threads", () => {
    expect(totalOpen(all)).toBe(7);
  });
});
