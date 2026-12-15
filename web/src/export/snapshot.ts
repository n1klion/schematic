// What an export draws: the diagram as shown (its tables, their current positions), independent of the canvas.

import type { Schema } from "../model";
import type { BadgeSource } from "../render/badges";
import type { GlyphSource } from "../render/glyphs";
import type { Highlights } from "../render/highlights";
import { type Box, lineShape } from "../render/lineGeometry";
import { endpointRow } from "../render/scene";

export interface DiagramSnapshot {
  schema: Schema;
  /** Schema table index of every slot. */
  tables: Uint32Array;
  /** `[x, y]` per slot. */
  positions: Float32Array;
  /** `[w, h]` per schema table. */
  sizes: Float64Array;
  atlas: GlyphSource;
  /** Tables marked by a visual diff (by table id), or null. */
  highlights: Highlights | null;
  /** The comment badges of the shown file, by slot. */
  badges: BadgeSource[];
}

/** `[w, h]` per slot. */
export function slotSizes(s: Pick<DiagramSnapshot, "tables" | "sizes">): Float32Array {
  const out = new Float32Array(s.tables.length * 2);
  s.tables.forEach((t, i) => {
    out[i * 2] = s.sizes[t * 2]!;
    out[i * 2 + 1] = s.sizes[t * 2 + 1]!;
  });
  return out;
}

/** The snapshot of only `slots` (any order, duplicates ignored); lines, groups and badges follow the tables. */
export function subsetSnapshot(s: DiagramSnapshot, slots: Iterable<number>): DiagramSnapshot {
  const keep = [...new Set(slots)].filter((i) => i >= 0 && i < s.tables.length).sort((a, b) => a - b);
  const to = new Map(keep.map((from, i) => [from, i]));
  const positions = new Float32Array(keep.length * 2);
  keep.forEach((from, i) => {
    positions[i * 2] = s.positions[from * 2]!;
    positions[i * 2 + 1] = s.positions[from * 2 + 1]!;
  });
  return {
    ...s,
    tables: Uint32Array.from(keep, (from) => s.tables[from]!),
    positions,
    badges: s.badges.flatMap((b) => (to.has(b.slot) ? [{ ...b, slot: to.get(b.slot)! }] : [])),
  };
}

export interface LineGeom {
  /** Schema ref index. */
  ref: number;
  /** Bezier control points `[x0, y0, x1, y1, x2, y2, x3, y3]` in world coordinates, between the two stub ends. */
  cp: number[];
  /** Where the line meets each card edge (the markers sit there; a straight stub joins them to `cp`). */
  from: [number, number];
  to: [number, number];
  /** Side the line leaves each card through: +1 right edge, -1 left edge. */
  fromSide: 1 | -1;
  toSide: 1 | -1;
}

/** The curve of every ref whose two tables are both in the snapshot (the same geometry the canvas draws). */
export function lineGeometry(s: DiagramSnapshot): LineGeom[] {
  const slotOf = new Map<number, number>();
  s.tables.forEach((t, i) => slotOf.set(t, i));
  const box = (slot: number): Box => ({ x: s.positions[slot * 2]!, y: s.positions[slot * 2 + 1]!, w: s.sizes[s.tables[slot]! * 2]! });
  const out: LineGeom[] = [];
  s.schema.refs.forEach((r, ref) => {
    const a = slotOf.get(r.from.table);
    const b = slotOf.get(r.to.table);
    if (a === undefined || b === undefined) return;
    const g = lineShape(box(a), box(b), endpointRow(s.schema, r.from), endpointRow(s.schema, r.to), a === b);
    out.push({ ref, cp: g.cp, from: g.from, to: g.to, fromSide: g.sA, toSide: g.sB });
  });
  return out;
}

/** The part of the snapshot an export covers: all of it, or the tables of the selection (`slots`; all when none). */
export function scoped<T extends DiagramSnapshot>(s: T, slots: number[], scope: "all" | "selection"): T {
  return scope === "selection" && slots.length > 0 ? { ...s, ...subsetSnapshot(s, slots) } : s;
}
