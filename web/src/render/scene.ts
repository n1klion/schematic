// Turns the schema model into GPU instance data. Geometry is in table-local coordinates; a table's position lives
// in a float texture, so moving a table never rebuilds its instances.

import type { Endpoint, Schema, Table } from "../model";
import { type GlyphSource, SDF_SIZE, type Weight, measureText } from "./glyphs";
import type { Highlights } from "./highlights";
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

/** Zoom below which the diagram switches to the far level of detail (row text is ~4 px here). */
export const FAR_ZOOM = 0.35;
/** Share of the tint color mixed into a card body at far zoom. */
export const FAR_TINT = 0.25;
/** Far-zoom table titles are enlarged up to this share of the card width. */
const FAR_TITLE_FILL = 0.9;
const FAR_TITLE_MIN_PX = 11;
const GROUP_TITLE_PX = 14;
const GROUP_TITLE_MIN_PX = 13;
const GROUP_TITLE_MAX_K = 40;

/** Rect instance (36 bytes): x y w h f32 @0 | fill rgba8 @16 | stroke rgba8 @20 | radius f32 @24 | slot u32 @28 |
 * tint rgba8 @32. Tint rgb is mixed into the fill at far zoom by the tint alpha (0 = no tint). */
export const RECT_WORDS = 9;
/** Glyph instance (28 bytes): x y scale f32 @0 | atlas u v w h u16 @12 | color rgba8 @20 | slot u32 @24. */
export const GLYPH_WORDS = 7;
/**
 * Label glyph instance (52 bytes), a glyph that keeps a minimum on-screen size and scales around its anchor:
 * anchor x y f32 @0 | offset dx dy f32 @8 (base px, from the anchor) | scale f32 @16 (base px / SDF_SIZE) |
 * atlas u v w h u16 @20 | color rgba8 @28 | slot u32 @32 | minPx f32 @36 | maxK f32 @40 | zoomMin f32 @44 |
 * zoomMax f32 @48. Visible for zoomMin <= zoom < zoomMax; k = clamp(minPx / (basePx * zoom), 1, maxK).
 * Anchor is table-local, or world when slot is NO_SLOT.
 */
export const LABEL_WORDS = 13;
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
  labels = new Instances(LABEL_WORDS);

  /** Width in pixels of the string last returned by `fit`. */
  fitted = 0;

  constructor(
    readonly atlas: GlyphSource,
    glyphCapacity = 1024,
  ) {
    this.glyphs = new Instances(GLYPH_WORDS, glyphCapacity);
  }

  rect(x: number, y: number, w: number, h: number, fill: number, stroke: number, radius: number, slot: number, tint = 0) {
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
    u32[i + 8] = tint;
  }

  /**
   * Adds a label: `text` laid out from `(ox, oy)` (left end of the baseline, base px from the anchor). The layout
   * is fixed; the renderer scales it around the anchor. Returns nothing: callers measure with `fit`/`measureText`.
   */
  label(
    text: string,
    ax: number,
    ay: number,
    ox: number,
    oy: number,
    px: number,
    weight: Weight,
    color: number,
    slot: number,
    minPx: number,
    maxK: number,
    zoomMin: number,
    zoomMax: number,
  ) {
    const scale = px / SDF_SIZE;
    let pen = ox;
    for (let k = 0; k < text.length; k++) {
      const cp = text.codePointAt(k)!;
      if (cp > 0xffff) k++;
      const g = this.atlas.glyph(cp, weight);
      if (g.w > 0) {
        const i = this.labels.push();
        const v = this.labels; // `push` may have reallocated the views
        v.f32[i] = ax;
        v.f32[i + 1] = ay;
        v.f32[i + 2] = pen + g.left * scale;
        v.f32[i + 3] = oy + g.top * scale;
        v.f32[i + 4] = scale;
        v.u16[(i + 5) * 2] = g.u;
        v.u16[(i + 5) * 2 + 1] = g.v;
        v.u16[(i + 6) * 2] = g.w;
        v.u16[(i + 6) * 2 + 1] = g.h;
        v.u32[i + 7] = color;
        v.u32[i + 8] = slot;
        v.f32[i + 9] = minPx;
        v.f32[i + 10] = maxK;
        v.f32[i + 11] = zoomMin;
        v.f32[i + 12] = zoomMax;
      }
      pen += g.advance * scale;
    }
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
  /** Far-zoom table titles. */
  labels: Instances;
  /** First instance of every slot, plus a final end entry: slot `s` owns `[start[s], start[s + 1])`. */
  rectStart: Uint32Array;
  glyphStart: Uint32Array;
  labelStart: Uint32Array;
}

/** `color` with its alpha replaced by `alpha` (0..1). */
function withAlpha(color: number, alpha: number): number {
  return ((color & 0x00ffffff) | (Math.round(alpha * 255) << 24)) >>> 0;
}

/** `a` moved towards `b` by `t` (0..1), opaque. */
export function mixColor(a: number, b: number, t: number): number {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (ch(0) | (ch(8) << 8) | (ch(16) << 16) | (255 << 24)) >>> 0;
}

/** Share of the mark color mixed into a marked card, and into its far-zoom tint. */
export const MARK_FILL = 0.14;
export const MARK_TINT = 0.5;
/** Opacity of the row band of an added or changed column. */
const COLUMN_BAND = 0.3;
const MARK_TEXT: Record<string, string> = { added: "new", modified: "changed", removed: "removed" };

export function headerColor(schema: Schema, t: Table, theme: Theme): number {
  if (t.color) return rgba(t.color);
  const engine = schema.databases[t.database]?.engine ?? "postgres";
  return rgba(theme.header[t.kind === "table" || t.kind === "collection" ? engine : t.kind]);
}

/**
 * `highlights` (visual diff, by table id) marks tables: the card is tinted and outlined in the mark's color, a tag
 * ("new", "changed", "removed") sits in the header, changed columns get a colored row band, and the far-zoom tint
 * uses the mark color. Removed tables are drawn dimmed. Unmarked tables are drawn as usual.
 */
export function buildScene(
  schema: Schema,
  tables: Uint32Array,
  allSizes: Float64Array,
  atlas: GlyphSource,
  theme: Theme,
  highlights?: Highlights | null,
): Scene {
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
  const labelStart = new Uint32Array(n + 1);
  const card = rgba(theme.card);
  const border = rgba(theme.border);
  const titleColor = rgba(theme.title);
  const kindColor = rgba(theme.kind);
  const nameColor = rgba(theme.text);
  const typeColor = rgba(theme.muted);
  const farColor = rgba(theme.text);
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
    labelStart[s] = b.labels.count;

    const mark = highlights?.get(t.id);
    let head = headerColor(schema, t, theme);
    let fill = card;
    let stroke = border;
    let tint = withAlpha(head, FAR_TINT);
    let rowName = nameColor;
    if (mark) {
      const mc = rgba(theme.diff[mark.mark]);
      fill = mixColor(card, mc, MARK_FILL);
      stroke = mc;
      tint = withAlpha(mc, MARK_TINT);
      if (mark.mark === "removed") {
        head = mixColor(head, mc, 0.6);
        rowName = typeColor;
      }
    }
    b.rect(0, 0, w, h, fill, stroke, RADIUS, s, tint);
    b.rect(0, 0, w, HEADER, head, none, RADIUS, s);
    b.rect(0, HEADER / 2, w, HEADER / 2, head, none, 0, s);

    const kind = KIND_LABEL[t.kind];
    let titleMax = w - 2 * PAD;
    let right = w - PAD;
    if (kind) {
      const kw = measureText(atlas, kind, KIND_PX, 0);
      right -= kw;
      b.text(kind, right, 19, KIND_PX, 0, kindColor, s);
      titleMax -= kw + PAD;
      right -= PAD;
    }
    if (mark) {
      const tag = MARK_TEXT[mark.mark]!;
      const tw = measureText(atlas, tag, KIND_PX, 1);
      b.text(tag, right - tw, 19, KIND_PX, 1, titleColor, s);
      titleMax -= tw + PAD;
    }
    b.text(b.fit(localName(t), titleMax, TITLE_PX, 1), PAD, 20, TITLE_PX, 1, titleColor, s);

    // Far zoom: the title centered on the card, enlarged up to FAR_TITLE_FILL of its width.
    const farMax = w * FAR_TITLE_FILL;
    const farTitle = b.fit(localName(t), farMax, TITLE_PX, 1);
    const farW = b.fitted;
    b.label(farTitle, w / 2, h / 2, -farW / 2, TITLE_PX * 0.35, TITLE_PX, 1, farColor, s, FAR_TITLE_MIN_PX, Math.max(1, farMax / farW), 0, FAR_ZOOM);

    t.columns.forEach((c, i) => {
      const y = HEADER + i * ROW + 14;
      const cm = mark?.columns.get(c.name);
      if (cm) {
        // An added or changed column: a colored band over the row with a solid edge on the left.
        const cc = cm === "added" ? theme.diff.added : theme.diff.modified;
        b.rect(1, HEADER + i * ROW, w - 2, ROW, rgba(cc, COLUMN_BAND), none, 0, s);
        b.rect(1, HEADER + i * ROW, 3, ROW, rgba(cc), none, 0, s);
      }
      const weight: Weight = c.pk ? 1 : 0;
      const nameFull = measureText(atlas, c.name, ROW_PX, weight);
      const name = b.fit(c.name, Math.min(nameFull, (w - 2 * PAD) * 0.6) + 0.5, ROW_PX, weight, nameFull);
      const nameW = b.fitted;
      b.text(name, PAD, y, ROW_PX, weight, rowName, s);
      const ty = b.fit(c.ty.text, w - 2 * PAD - nameW - 12, ROW_PX, 0);
      b.text(ty, w - PAD - b.fitted, y, ROW_PX, 0, typeColor, s);
    });
  }
  rectStart[n] = b.rects.count;
  glyphStart[n] = b.glyphs.count;
  labelStart[n] = b.labels.count;
  return { tables, sizes, rects: b.rects, glyphs: b.glyphs, labels: b.labels, rectStart, glyphStart, labelStart };
}

export const GROUP_PADDING = 28;
export const GROUP_TITLE = 30;

function clampK(k: number): number {
  return Math.min(GROUP_TITLE_MAX_K, Math.max(1, k));
}

/** Group boxes around their member tables, in world coordinates. Rebuilt whenever tables move. */
export function buildGroups(
  schema: Schema,
  scene: Scene,
  positions: Float32Array,
  atlas: GlyphSource,
  theme: Theme,
): { rects: Instances; labels: Instances } {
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
    // The title hangs from the top-left corner and grows from it, up to the box width.
    const title = b.fit(g.name, Math.max(1, x1 - x0 - 28), GROUP_TITLE_PX, 1);
    const maxK = clampK((x1 - x0 - 28) / Math.max(1, b.fitted));
    b.label(title, x0 + 14, y0 + 10, 0, 14, GROUP_TITLE_PX, 1, rgba(color), NO_SLOT, GROUP_TITLE_MIN_PX, maxK, 0, Infinity);
  }
  return { rects: b.rects, labels: b.labels };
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

/**
 * Relationship lines between the tables of the scene. The shader reads table positions, so dragging needs no rebuild.
 * `refs`, when given, receives the schema ref index of every line instance.
 */
export function buildLines(schema: Schema, scene: Scene, theme: Theme, refs?: number[]): Instances {
  const lines = new Instances(LINE_WORDS, Math.max(16, schema.refs.length));
  const slotOf = new Map<number, number>();
  scene.tables.forEach((t, s) => slotOf.set(t, s));
  for (let ri = 0; ri < schema.refs.length; ri++) {
    const r = schema.refs[ri]!;
    const a = slotOf.get(r.from.table);
    const b = slotOf.get(r.to.table);
    if (a === undefined || b === undefined) continue;
    refs?.push(ri);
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
