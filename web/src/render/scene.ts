// Turns the schema model into GPU instance data. Geometry is in table-local coordinates; a table's position lives
// in a float texture, so moving a table never rebuilds its instances.

import type { Endpoint, Schema, Table } from "../model";
import { type GlyphSource, SDF_SIZE, type Weight, measureText } from "./glyphs";
import { type Theme, rgba } from "./theme";

export const HEADER = 30;
export const ROW = 20;
const PAD = 10;
const TITLE_PX = 13;
const ROW_PX = 12;
const KIND_PX = 10;
const MIN_W = 160;
const MAX_W = 420;
export const RADIUS = 6;
/** `slot` value for instances in world coordinates (not attached to a table). */
export const NO_SLOT = 0xffffffff;

export const RECT_WORDS = 8; // x y w h | fill | stroke | radius | slot
export const GLYPH_WORDS = 7; // x y scale | u v | w h | color | slot
/** slotA | rowA | slotB | rowB | color | flags (see `LINE_*`). */
export const LINE_WORDS = 6;
export const LINE_DASHED = 1;
export const LINE_FROM_MANY = 2;
export const LINE_FROM_ONE = 4;
export const LINE_TO_MANY = 8;
export const LINE_TO_ONE = 16;

/** A growable instance buffer viewed as f32/u32/u16. */
export class Instances {
  buf: ArrayBuffer;
  f32: Float32Array;
  u32: Uint32Array;
  u16: Uint16Array;
  count = 0;

  constructor(
    readonly words: number,
    capacity = 1024,
  ) {
    this.buf = new ArrayBuffer(capacity * words * 4);
    this.f32 = new Float32Array(this.buf);
    this.u32 = new Uint32Array(this.buf);
    this.u16 = new Uint16Array(this.buf);
  }

  /** Reserves one instance and returns its first word index. */
  push(): number {
    if ((this.count + 1) * this.words > this.u32.length) {
      const next = new ArrayBuffer(this.buf.byteLength * 2);
      new Uint32Array(next).set(this.u32);
      this.buf = next;
      this.f32 = new Float32Array(next);
      this.u32 = new Uint32Array(next);
      this.u16 = new Uint16Array(next);
    }
    return this.count++ * this.words;
  }

  get bytes(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.count * this.words * 4);
  }
}

export class Builder {
  rects = new Instances(RECT_WORDS);
  glyphs: Instances;

  /** Width in pixels of the string last returned by `fit`. */
  fitted = 0;

  constructor(
    readonly atlas: GlyphSource,
    glyphCapacity = 1024,
  ) {
    this.glyphs = new Instances(GLYPH_WORDS, glyphCapacity);
  }

  rect(x: number, y: number, w: number, h: number, fill: number, stroke: number, radius: number, slot: number) {
    const i = this.rects.push();
    const { f32, u32 } = this.rects;
    f32[i] = x;
    f32[i + 1] = y;
    f32[i + 2] = w;
    f32[i + 3] = h;
    u32[i + 4] = fill;
    u32[i + 5] = stroke;
    f32[i + 6] = radius;
    u32[i + 7] = slot;
  }

  /** Draws `text` with its baseline at `y`; returns the pen position after it. */
  text(text: string, x: number, y: number, px: number, weight: Weight, color: number, slot: number): number {
    const scale = px / SDF_SIZE;
    let pen = x;
    for (let k = 0; k < text.length; k++) {
      const cp = text.codePointAt(k)!;
      if (cp > 0xffff) k++;
      const g = this.atlas.glyph(cp, weight);
      if (g.w > 0) {
        const i = this.glyphs.push();
        // `push` may have reallocated the views.
        const v = this.glyphs;
        v.f32[i] = pen + g.left * scale;
        v.f32[i + 1] = y + g.top * scale;
        v.f32[i + 2] = scale;
        v.u16[(i + 3) * 2] = g.u;
        v.u16[(i + 3) * 2 + 1] = g.v;
        v.u16[(i + 4) * 2] = g.w;
        v.u16[(i + 4) * 2 + 1] = g.h;
        v.u32[i + 5] = color;
        v.u32[i + 6] = slot;
      }
      pen += g.advance * scale;
    }
    return pen;
  }

  /**
   * Cuts `text` with an ellipsis so it fits in `max` pixels; the result's width is left in `fitted`. Pass `width`
   * when the full width of `text` is already known.
   */
  fit(text: string, max: number, px: number, weight: Weight, width = measureText(this.atlas, text, px, weight)): string {
    if (width <= max) {
      this.fitted = width;
      return text;
    }
    const scale = px / SDF_SIZE;
    const ellipsis = this.atlas.glyph(0x2026, weight).advance * scale;
    let pen = 0;
    let end = 0; // string index after the longest prefix that fits together with the ellipsis
    let endPen = 0;
    for (let i = 0; i < text.length; ) {
      const cp = text.codePointAt(i)!;
      const next = i + (cp > 0xffff ? 2 : 1);
      pen += this.atlas.glyph(cp, weight).advance * scale;
      if (pen + ellipsis > max) break;
      end = next;
      endPen = pen;
      i = next;
    }
    this.fitted = endPen + ellipsis;
    return text.slice(0, end) + "…";
  }
}

const KIND_LABEL: Record<string, string> = {
  view: "view",
  materialized_view: "mat. view",
  dictionary: "dictionary",
  embed: "embed",
};

export function localName(t: Table): string {
  return t.schema ? `${t.schema}.${t.name}` : t.name;
}

/** Card size of every table in the schema (the layout needs all of them). */
export function measureTables(schema: Schema, atlas: GlyphSource): Float64Array {
  const sizes = new Float64Array(schema.tables.length * 2);
  schema.tables.forEach((t, i) => {
    const kind = KIND_LABEL[t.kind];
    let w = measureText(atlas, localName(t), TITLE_PX, 1) + 2 * PAD;
    if (kind) w += measureText(atlas, kind, KIND_PX, 0) + PAD;
    for (const c of t.columns) {
      const cw = measureText(atlas, c.name, ROW_PX, c.pk ? 1 : 0) + measureText(atlas, c.ty.text, ROW_PX, 0);
      w = Math.max(w, cw + 2 * PAD + 16);
    }
    sizes[i * 2] = Math.ceil(Math.min(MAX_W, Math.max(MIN_W, w)));
    sizes[i * 2 + 1] = HEADER + ROW * Math.max(1, t.columns.length);
  });
  return sizes;
}

export interface Scene {
  /** Schema table index of every slot. */
  tables: Uint32Array;
  /** `[w, h]` per slot. */
  sizes: Float32Array;
  rects: Instances;
  glyphs: Instances;
  /** First instance of every slot, plus a final end entry: slot `s` owns `[start[s], start[s + 1])`. */
  rectStart: Uint32Array;
  glyphStart: Uint32Array;
}

export function headerColor(schema: Schema, t: Table, theme: Theme): number {
  if (t.color) return rgba(t.color);
  const engine = schema.databases[t.database]?.engine ?? "postgres";
  return rgba(theme.header[t.kind === "table" || t.kind === "collection" ? engine : t.kind]);
}

export function buildScene(schema: Schema, tables: Uint32Array, allSizes: Float64Array, atlas: GlyphSource, theme: Theme): Scene {
  let chars = 0;
  for (const ti of tables) {
    const t = schema.tables[ti]!;
    chars += t.name.length + (t.schema?.length ?? 0) + 12;
    for (const c of t.columns) chars += c.name.length + c.ty.text.length;
  }
  const b = new Builder(atlas, chars);
  const n = tables.length;
  const sizes = new Float32Array(n * 2);
  const rectStart = new Uint32Array(n + 1);
  const glyphStart = new Uint32Array(n + 1);
  const card = rgba(theme.card);
  const border = rgba(theme.border);
  const titleColor = rgba(theme.title);
  const kindColor = rgba(theme.kind);
  const nameColor = rgba(theme.text);
  const typeColor = rgba(theme.muted);
  const none = 0;

  for (let s = 0; s < n; s++) {
    const ti = tables[s]!;
    const t = schema.tables[ti]!;
    const w = allSizes[ti * 2]!;
    const h = allSizes[ti * 2 + 1]!;
    sizes[s * 2] = w;
    sizes[s * 2 + 1] = h;
    rectStart[s] = b.rects.count;
    glyphStart[s] = b.glyphs.count;

    const head = headerColor(schema, t, theme);
    b.rect(0, 0, w, h, card, border, RADIUS, s);
    b.rect(0, 0, w, HEADER, head, none, RADIUS, s);
    b.rect(0, HEADER / 2, w, HEADER / 2, head, none, 0, s);

    const kind = KIND_LABEL[t.kind];
    let titleMax = w - 2 * PAD;
    if (kind) {
      const kw = measureText(atlas, kind, KIND_PX, 0);
      b.text(kind, w - PAD - kw, 19, KIND_PX, 0, kindColor, s);
      titleMax -= kw + PAD;
    }
    b.text(b.fit(localName(t), titleMax, TITLE_PX, 1), PAD, 20, TITLE_PX, 1, titleColor, s);

    t.columns.forEach((c, i) => {
      const y = HEADER + i * ROW + 14;
      const weight: Weight = c.pk ? 1 : 0;
      const nameFull = measureText(atlas, c.name, ROW_PX, weight);
      const name = b.fit(c.name, Math.min(nameFull, (w - 2 * PAD) * 0.6) + 0.5, ROW_PX, weight, nameFull);
      const nameW = b.fitted;
      b.text(name, PAD, y, ROW_PX, weight, nameColor, s);
      const ty = b.fit(c.ty.text, w - 2 * PAD - nameW - 12, ROW_PX, 0);
      b.text(ty, w - PAD - b.fitted, y, ROW_PX, 0, typeColor, s);
    });
  }
  rectStart[n] = b.rects.count;
  glyphStart[n] = b.glyphs.count;
  return { tables, sizes, rects: b.rects, glyphs: b.glyphs, rectStart, glyphStart };
}

export const GROUP_PADDING = 28;
export const GROUP_TITLE = 30;

/** Group boxes around their member tables, in world coordinates. Rebuilt whenever tables move. */
export function buildGroups(
  schema: Schema,
  scene: Scene,
  positions: Float32Array,
  atlas: GlyphSource,
  theme: Theme,
): { rects: Instances; glyphs: Instances } {
  const b = new Builder(atlas);
  const slotOf = new Map<number, number>();
  scene.tables.forEach((t, s) => slotOf.set(t, s));
  for (const g of schema.groups) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const t of g.tables) {
      const s = slotOf.get(t);
      if (s === undefined) continue;
      const x = positions[s * 2]!;
      const y = positions[s * 2 + 1]!;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + scene.sizes[s * 2]!);
      y1 = Math.max(y1, y + scene.sizes[s * 2 + 1]!);
    }
    if (x0 === Infinity) continue;
    const color = g.color ?? theme.group;
    x0 -= GROUP_PADDING;
    x1 += GROUP_PADDING;
    y0 -= GROUP_PADDING + GROUP_TITLE;
    y1 += GROUP_PADDING;
    b.rect(x0, y0, x1 - x0, y1 - y0, rgba(color, 0.07), rgba(color, 0.55), 12, NO_SLOT);
    b.text(g.name, x0 + 14, y0 + 24, 14, 1, rgba(color), NO_SLOT);
  }
  return { rects: b.rects, glyphs: b.glyphs };
}

/** Y of the attachment point of a line end inside the card: the first column's row, or the header center. */
function endpointRow(schema: Schema, e: Endpoint): number {
  const c = e.columns[0];
  if (c === undefined || c >= (schema.tables[e.table]?.columns.length ?? 0)) return HEADER / 2;
  return HEADER + c * ROW + ROW / 2;
}

function cardinalityFlags(e: Endpoint, many: number, one: number): number {
  return e.cardinality === "many" ? many : e.cardinality === "one" ? one : 0;
}

/** Relationship lines between the tables of the scene. The shader reads table positions, so dragging needs no rebuild. */
export function buildLines(schema: Schema, scene: Scene, theme: Theme): Instances {
  const lines = new Instances(LINE_WORDS, Math.max(16, schema.refs.length));
  const slotOf = new Map<number, number>();
  scene.tables.forEach((t, s) => slotOf.set(t, s));
  for (const r of schema.refs) {
    const a = slotOf.get(r.from.table);
    const b = slotOf.get(r.to.table);
    if (a === undefined || b === undefined) continue;
    const i = lines.push();
    const { f32, u32 } = lines;
    const dashed = r.kind !== "reference";
    const base = r.cross_database ? theme.line.crossDatabase : theme.line[r.kind];
    u32[i] = a;
    f32[i + 1] = endpointRow(schema, r.from);
    u32[i + 2] = b;
    f32[i + 3] = endpointRow(schema, r.to);
    u32[i + 4] = rgba(r.color ?? base);
    u32[i + 5] =
      (dashed ? LINE_DASHED : 0) |
      cardinalityFlags(r.from, LINE_FROM_MANY, LINE_FROM_ONE) |
      cardinalityFlags(r.to, LINE_TO_MANY, LINE_TO_ONE);
  }
  return lines;
}
