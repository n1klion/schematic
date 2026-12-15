// Where the open-thread counts of a file land in its schema: shared by the canvas badges and the editor gutter.

import type { Count, ThreadAnchor } from "../api/comments";
import type { Schema } from "../model";

export interface Marker {
  /** Schema table index. */
  table: number;
  /** Column index; null: the table itself. */
  column: number | null;
  anchor: ThreadAnchor;
  open: number;
}

/** The counts whose table (and column) exist in `schema`; anchors that are gone have no place and are dropped. */
export function resolveMarkers(schema: Schema, counts: readonly Count[]): Marker[] {
  const tables = new Map<string, number>();
  schema.tables.forEach((t, i) => tables.set(t.id, i));
  const out: Marker[] = [];
  for (const c of counts) {
    const ti = tables.get(c.table);
    if (ti === undefined || c.open <= 0) continue;
    let column: number | null = null;
    if (c.column !== null) {
      column = schema.tables[ti]!.columns.findIndex((col) => col.name === c.column);
      if (column < 0) continue;
    }
    out.push({ table: ti, column, anchor: { table: c.table, column: c.column }, open: c.open });
  }
  return out;
}

/** Counts of one file; the "no file" (deleted) ones never belong to an open file. */
export const countsOfFile = (counts: readonly Count[], fileId: string | null): Count[] =>
  fileId === null ? [] : counts.filter((c) => c.file_id === fileId);

/** Total of open threads. */
export const totalOpen = (counts: readonly Count[]): number => counts.reduce((n, c) => n + c.open, 0);
