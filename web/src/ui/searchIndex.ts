// Search over table and column names. The index is built once per schema; a query is a linear scan of lowercase
// strings, which stays in the low milliseconds for thousands of tables.

import type { Schema } from "../model";
import { tableLabel } from "../inspector/describe";

export interface SearchIndex {
  /** Lowercase `schema.name` per table. */
  names: string[];
  /** Lowercase column names per table. */
  columns: string[][];
}

export interface SearchHit {
  /** Schema table index. */
  table: number;
  /** Indices of the columns whose names match. */
  columns: number[];
  /** The table name matches (else only columns do). */
  byName: boolean;
}

export interface SearchResult {
  /** At most `cap` hits: name matches first (prefix matches before the rest), then column-only matches. */
  hits: SearchHit[];
  /** Number of matching tables, including those cut off by the cap. */
  total: number;
}

export function buildSearchIndex(schema: Schema): SearchIndex {
  return {
    names: schema.tables.map((t) => tableLabel(t).toLowerCase()),
    columns: schema.tables.map((t) => t.columns.map((c) => c.name.toLowerCase())),
  };
}

/**
 * Tables among `tables` (all when omitted) whose name or any column name contains `query`, case-insensitively.
 * An empty query matches nothing.
 */
export function searchTables(index: SearchIndex, query: string, tables?: ArrayLike<number>, cap = 200): SearchResult {
  const q = query.trim().toLowerCase();
  if (!q) return { hits: [], total: 0 };
  const prefix: SearchHit[] = [];
  const named: SearchHit[] = [];
  const byColumn: SearchHit[] = [];
  const n = tables ? tables.length : index.names.length;
  for (let k = 0; k < n; k++) {
    const t = tables ? tables[k]! : k;
    const name = index.names[t]!;
    const at = name.indexOf(q);
    const columns: number[] = [];
    index.columns[t]!.forEach((c, i) => {
      if (c.includes(q)) columns.push(i);
    });
    if (at < 0 && columns.length === 0) continue;
    (at === 0 ? prefix : at > 0 ? named : byColumn).push({ table: t, columns, byName: at >= 0 });
  }
  const all = prefix.concat(named, byColumn);
  return { hits: all.slice(0, cap), total: all.length };
}
