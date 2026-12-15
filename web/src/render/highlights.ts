// Which tables of a proposal's version differ from its base: the data behind the visual diff on the canvas.

import type { Column, Schema, Table } from "../model";

export type TableMark = "added" | "modified" | "removed";
export type ColumnMark = "added" | "changed";

export interface TableHighlight {
  mark: TableMark;
  /** Added and changed columns of the table, by column name (empty for added and removed tables: the whole table counts). */
  columns: Map<string, ColumnMark>;
  /** Columns the base has and the new version lacks (only listed: they cannot be drawn on the card). */
  removedColumns: string[];
}

/** Table id to its highlight; tables that are not in it are unchanged. */
export type Highlights = Map<string, TableHighlight>;

export interface MarkCounts {
  added: number;
  modified: number;
  removed: number;
}

/** What makes a column "changed": the type or a constraint, not its note or position. */
function columnKey(c: Column): string {
  return JSON.stringify([c.ty.text, c.pk, c.not_null, c.unique, c.increment, c.fk, c.default]);
}

/** Table-level attributes besides the columns: a difference there marks the table "modified". */
function tableKey(t: Table): string {
  // Indexes carry source spans at runtime: compare their content only, or any edit above the table marks it.
  const indexes = t.indexes.map((i) => [
    i.columns.map((p) => [p.expr, p.is_expression, p.order]),
    i.pk,
    i.unique,
    i.name,
    i.kind,
    i.note,
  ]);
  return JSON.stringify([t.kind, t.query, indexes, t.color, t.note]);
}

/**
 * Classifies the tables of `next` against `base` by table id: new ids are added, ids that disappeared are removed,
 * and a table whose columns (added, removed or changed by name, type and constraints) or attributes differ is
 * modified. A null `base` (a file the base revision lacks) makes every table added.
 */
export function classifyTables(base: Schema | null, next: Schema): Highlights {
  const out: Highlights = new Map();
  const before = new Map<string, Table>();
  for (const t of base?.tables ?? []) before.set(t.id, t);
  const seen = new Set<string>();
  for (const t of next.tables) {
    seen.add(t.id);
    const old = before.get(t.id);
    if (!old) {
      out.set(t.id, { mark: "added", columns: new Map(), removedColumns: [] });
      continue;
    }
    const columns = new Map<string, ColumnMark>();
    const oldCols = new Map(old.columns.map((c) => [c.name, c]));
    for (const c of t.columns) {
      const o = oldCols.get(c.name);
      if (!o) columns.set(c.name, "added");
      else if (columnKey(o) !== columnKey(c)) columns.set(c.name, "changed");
    }
    const names = new Set(t.columns.map((c) => c.name));
    const removedColumns = old.columns.filter((c) => !names.has(c.name)).map((c) => c.name);
    if (columns.size > 0 || removedColumns.length > 0 || tableKey(old) !== tableKey(t)) {
      out.set(t.id, { mark: "modified", columns, removedColumns });
    }
  }
  for (const [id] of before) {
    if (!seen.has(id)) out.set(id, { mark: "removed", columns: new Map(), removedColumns: [] });
  }
  return out;
}

/** Number of tables per mark. */
export function countMarks(h: Highlights): MarkCounts {
  const c: MarkCounts = { added: 0, modified: 0, removed: 0 };
  for (const t of h.values()) c[t.mark]++;
  return c;
}

/** Ids of the removed tables, in the order of `base`. */
export function removedIds(base: Schema, h: Highlights): string[] {
  return base.tables.filter((t) => h.get(t.id)?.mark === "removed").map((t) => t.id);
}
