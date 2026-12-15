// Ghosts: tables a proposal removes, drawn from the base version so the reviewer sees what disappears.

import type { Ref, Schema, Table } from "../model";

/** Line color of the relationships of removed tables. */
const GHOST_LINE = "#d1242f";
/** Gap between the ghosts and the tables, and between stacked ghosts, in world units. */
const GAP = 60;

export interface Merged {
  schema: Schema;
  /** Index of the first ghost table in `schema.tables`; the ghosts fill the rest. */
  first: number;
  /** The base's ids of the ghosts, in order. */
  ids: string[];
}

/**
 * `schema` with the tables of `base` named by `ids` appended (after the real ones), and the relationships of the base
 * that touch them and whose other end exists. Ghosts carry no source spans and no embedding or enum links, so the
 * editor never mistakes them for text of the shown version.
 */
export function withGhosts(schema: Schema, base: Schema, ids: string[]): Merged {
  const first = schema.tables.length;
  const want = new Set(ids);
  const picked = base.tables.filter((t) => want.has(t.id));
  if (picked.length === 0) return { schema, first, ids: [] };

  const databases = [...schema.databases];
  const dbIndex = (i: number) => {
    const d = base.databases[i];
    if (!d) return 0;
    let at = databases.findIndex((x) => x.name === d.name && x.engine === d.engine);
    if (at < 0) at = databases.push(d) - 1;
    return at;
  };
  const ghosts: Table[] = picked.map((t) => ({
    ...t,
    database: dbIndex(t.database),
    owner: null,
    span: { start: 0, end: 0 },
    name_span: undefined,
    columns: t.columns.map((c) => ({ ...c, embed: null, enum_type: null, span: undefined, name_span: undefined })),
  }));
  const tables = [...schema.tables, ...ghosts];
  const indexById = new Map(tables.map((t, i) => [t.id, i]));

  const refs: Ref[] = [];
  const endpoint = (e: Ref["from"]) => {
    const src = base.tables[e.table];
    const at = src ? indexById.get(src.id) : undefined;
    if (!src || at === undefined) return null;
    const names = e.columns.flatMap((c) => (src.columns[c] ? [src.columns[c]!.name] : []));
    const into = tables[at]!.columns;
    return { ...e, table: at, columns: names.flatMap((n) => into.findIndex((c) => c.name === n)).filter((i) => i >= 0) };
  };
  for (const r of base.refs) {
    const a = base.tables[r.from.table]?.id;
    const b = base.tables[r.to.table]?.id;
    if (!(a && b) || !(want.has(a) || want.has(b))) continue;
    const from = endpoint(r.from);
    const to = endpoint(r.to);
    if (from && to) refs.push({ ...r, from, to, color: GHOST_LINE });
  }
  return { schema: { ...schema, databases, tables, refs: [...schema.refs, ...refs] }, first, ids: picked.map((t) => t.id) };
}

/** The stored main-diagram position of every table id of a layout JSON (empty for no or invalid layout). */
export function storedPositions(layoutJson: string): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  try {
    const l = JSON.parse(layoutJson || "{}") as { diagrams?: Record<string, { tables?: Record<string, { x?: unknown; y?: unknown }> }> };
    for (const [id, p] of Object.entries(l.diagrams?.[""]?.tables ?? {})) {
      if (typeof p.x === "number" && typeof p.y === "number") out.set(id, { x: p.x, y: p.y });
    }
  } catch {
    // an unreadable layout: the ghosts are stacked instead
  }
  return out;
}

/**
 * `[x, y]` for every ghost. A ghost keeps the position it had in the base layout, unless that is not stored or lies
 * over a shown table; then the ghosts are stacked in a column to the right of the shown tables.
 * `positions`/`sizes` are the shown tables (`[x, y]` and `[w, h]` each); `ghostSizes` is `[w, h]` per ghost.
 */
export function placeGhosts(ids: string[], ghostSizes: ArrayLike<number>, baseLayout: string, positions: ArrayLike<number>, sizes: ArrayLike<number>): Float64Array {
  const out = new Float64Array(ids.length * 2);
  const stored = storedPositions(baseLayout);
  const n = Math.floor(positions.length / 2);
  let right = -Infinity;
  let top = Infinity;
  for (let i = 0; i < n; i++) {
    right = Math.max(right, positions[i * 2]! + sizes[i * 2]!);
    top = Math.min(top, positions[i * 2 + 1]!);
  }
  if (n === 0) {
    right = 0;
    top = 0;
  }
  const overlaps = (x: number, y: number, w: number, h: number) => {
    for (let i = 0; i < n; i++) {
      const tx = positions[i * 2]!;
      const ty = positions[i * 2 + 1]!;
      if (x < tx + sizes[i * 2]! && tx < x + w && y < ty + sizes[i * 2 + 1]! && ty < y + h) return true;
    }
    return false;
  };
  let stackY = top;
  ids.forEach((id, k) => {
    const w = ghostSizes[k * 2]!;
    const h = ghostSizes[k * 2 + 1]!;
    const p = stored.get(id);
    if (p && !overlaps(p.x, p.y, w, h)) {
      out[k * 2] = p.x;
      out[k * 2 + 1] = p.y;
    } else {
      out[k * 2] = right + GAP;
      out[k * 2 + 1] = stackY;
      stackY += h + GAP / 2;
    }
  });
  return out;
}
