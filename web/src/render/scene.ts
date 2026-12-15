// Turns the schema model into GPU instance data. Geometry is in table-local coordinates; a table's position lives
// in a float texture, so moving a table never rebuilds its instances.

import type { Column, Endpoint, Schema, Table } from "../model";
import { ICON_BRACES, ICON_BUBBLE, ICON_DOT, ICON_KEY, ICON_LAYERS, ICON_LINK, type GlyphSource, SDF_SIZE, type Weight, measureText } from "./glyphs";
import type { Highlights, TableHighlight } from "./highlights";
import { type Theme, rgba } from "./theme";

// Card geometry: header 27, row 18, padding 8, icon column 15, radius 8; fonts 12 semibold / 11 / 10 monospaced.
// Every consumer (layout, hit-testing, line ports,
// badges) reads these constants.
export const HEADER = 27;
export const ROW = 18;
export const PAD = 8;
/** Width of the gutter with the row icon, and of the `{}` icon before an embed's title. */
export const ICON_COL = 15;
export const TITLE_PX = 12;
export const ROW_PX = 11;
export const TYPE_PX = 10;
export const KIND_PX = 9;
const MIN_W = 160;
const MAX_W = 420;
export const RADIUS = 8;
/** Height of the solid accent strip at the top of a card, world units. */
export const ACCENT_H = 3;
/** Baseline offsets: header texts from the header's middle, row texts from the row's middle. */
export const BASE = { title: 4.2, kind: 3.2, name: 4, type: 3.6 };
/** Icon boxes (square, top-left anchored): in a row, and the `{}` before an embed's title. */
export const ICON_PX = 10;
export const EMBED_ICON_PX = 10.5;
export const BUBBLE_PX = 11;
export const DOT_PX = 5;
/** Room for the comment icon at the right of a header. */
export const NOTE_W = 18;
/** Shadow offset in world units. */
export const SHADOW_DY = 2;
/** Gaussian sigma of the card shadow, world units. */
export const SHADOW_SIGMA = 6;
export const EMBED_DASH: [number, number] = [4, 3];
/** `slot` value for instances in world coordinates (not attached to a table). */
export const NO_SLOT = 0xffffffff;

/** Zoom below which the diagram switches to the far level of detail (row text is ~4 px here). */
export const FAR_ZOOM = 0.35;
/** Share of the tint color mixed into a card body at far zoom. */
export const FAR_TINT = 0.4;
/** Far-zoom table titles are enlarged up to this share of the card width. */
const FAR_TITLE_FILL = 0.9;
const FAR_TITLE_MIN_PX = 11;
export const GROUP_TITLE_PX = 14;
const GROUP_TITLE_MIN_PX = 13;
const GROUP_TITLE_MAX_K = 40;

/** Rect instance (40 bytes): x y w h f32 @0 | fill rgba8 @16 | stroke rgba8 @20 | radius f32 @24 | slot u32 @28 |
 * tint rgba8 @32 | flags u32 @36 (`RECT_*`). Tint rgb is mixed into the fill at far zoom by the tint alpha (0 = no
 * tint). With `RECT_CARD` the stroke is the header fill, and the tint rgb is also the accent strip color. */
export const RECT_WORDS = 10;
/** A soft drop shadow of the rect (`fill` is the shadow color; the rect itself is not drawn). */
export const RECT_SHADOW = 1;
/** The stroke is dashed (`EMBED_DASH`, world units). */
export const RECT_DASHED = 2;
/** Hairlines between rows: the rect covers the rows, the fill is the divider color. */
export const RECT_ROWS = 4;
/** A card body: the fill below the header, the "stroke" color in the header (HEADER high), and the hairline under it. */
export const RECT_CARD = 16;
/** With `RECT_CARD`: a solid strip of the tint color (`ACCENT_H` high) at the top, clipped by the card's corners. */
export const RECT_ACCENT = 32;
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

  rect(x: number, y: number, w: number, h: number, fill: number, stroke: number, radius: number, slot: number, tint = 0, flags = 0) {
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
    u32[i + 9] = flags;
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
    const r = fitText(this.atlas, text, max, px, weight, width);
    this.fitted = r.width;
    return r.text;
  }
}

/** `text` cut with an ellipsis to fit in `max` pixels, and the width of the result. */
export function fitText(atlas: GlyphSource, text: string, max: number, px: number, weight: Weight, width = measureText(atlas, text, px, weight)): { text: string; width: number } {
  if (width <= max) return { text, width };
  const scale = px / SDF_SIZE;
  const ellipsis = atlas.glyph(0x2026, weight).advance * scale;
  let pen = 0;
  let end = 0; // string index after the longest prefix that fits together with the ellipsis
  let endPen = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const next = i + (cp > 0xffff ? 2 : 1);
    pen += atlas.glyph(cp, weight).advance * scale;
    if (pen + ellipsis > max) break;
    end = next;
    endPen = pen;
    i = next;
  }
  return { text: text.slice(0, end) + "…", width: endPen + ellipsis };
}

/** Header tag of non-table kinds (embeds are recognizable by their dashed look). */
export const KIND_LABEL: Record<string, string> = {
  view: "view",
  materialized_view: "mat. view",
  dictionary: "dictionary",
};

/** The icon in the gutter of a column row: key for a primary key, link for a foreign key, `{}` / layers for embedded
 * documents (a single one / an array of them); null for a plain column. */
export function columnIcon(c: Column): number | null {
  if (c.pk) return ICON_KEY;
  if (c.fk) return ICON_LINK;
  if (c.embed !== null) return c.ty.array_dims > 0 ? ICON_LAYERS : ICON_BRACES;
  return null;
}

export function localName(t: Table): string {
  return t.schema ? `${t.schema}.${t.name}` : t.name;
}

/** Card size of every table in the schema (the layout needs all of them). Port of `TableRenderer.measuredWidth`. */
export function measureTables(schema: Schema, atlas: GlyphSource): Float64Array {
  const sizes = new Float64Array(schema.tables.length * 2);
  schema.tables.forEach((t, i) => {
    const kind = KIND_LABEL[t.kind];
    let w = measureText(atlas, localName(t), TITLE_PX, 1) + 2 * PAD + (t.note ? NOTE_W : 0) + (t.kind === "embed" ? 16 : 0);
    if (kind) w += measureText(atlas, kind, KIND_PX, 0) + PAD;
    for (const c of t.columns) {
      const cw =
        ICON_COL +
        measureText(atlas, c.name, ROW_PX, c.pk ? 1 : 0) +
        (c.note ? 8 : 0) +
        22 +
        measureText(atlas, c.ty.text, TYPE_PX, 2);
      w = Math.max(w, cw + 2 * PAD);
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
  /** One soft shadow per slot, drawn under every card. */
  shadows: Instances;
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
export function withAlpha(color: number, alpha: number): number {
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
export const COLUMN_BAND = 0.3;
export const MARK_TEXT: Record<string, string> = { added: "new", modified: "changed", removed: "removed" };

export function headerColor(schema: Schema, t: Table, theme: Theme): number {
  if (t.color) return rgba(t.color);
  const engine = schema.databases[t.database]?.engine ?? "postgres";
  return rgba(theme.header[t.kind === "table" || t.kind === "collection" ? engine : t.kind]);
}

/**
 * The color of an embed: its own, else the one of its nearest colored (or non-embed) ancestor through embedding
 * refs, else the neutral default (MongoGram `SceneStyle`).
 */
function embedColor(schema: Schema, ti: number, parent: Map<number, number>, theme: Theme): number {
  const own = schema.tables[ti]!;
  if (own.color) return rgba(own.color);
  const seen = new Set([ti]);
  for (let p = parent.get(ti); p !== undefined && seen.add(p); p = parent.get(p)) {
    const pt = schema.tables[p]!;
    if (pt.kind !== "embed" || pt.color) return headerColor(schema, pt, theme);
  }
  return headerColor(schema, own, theme);
}

/** The colors of one card. Shared by the canvas scene and the SVG export. */
export interface CardStyle {
  /** The accent: the table's own color (a neutral slate for a plain table). */
  base: number;
  /** Header background: the card color with a share of `base` mixed in. */
  head: number;
  fill: number;
  stroke: number;
  /** Far-zoom tint (rgb = `base`, or the mark color). */
  tint: number;
  /** The accent strip color; null for embeds (no strip). */
  accent: number | null;
  rowName: number;
  rowNullable: number;
  titleColor: number;
}

export function cardStyle(schema: Schema, ti: number, parent: Map<number, number>, theme: Theme, mark?: TableHighlight): CardStyle {
  const t = schema.tables[ti]!;
  const embed = t.kind === "embed";
  const card = rgba(theme.card);
  const border = rgba(theme.border);
  const nameColor = rgba(theme.text);
  const nullableColor = rgba(theme.text, 0.78);
  const typeColor = rgba(theme.muted);
  const base = embed ? embedColor(schema, ti, parent, theme) : headerColor(schema, t, theme);
  const neutral = !t.color && (embed || t.kind === "table" || t.kind === "collection");
  let head = mixColor(card, base, embed ? (theme.dark ? 0.3 : 0.2) : neutral ? theme.headNeutral : theme.headTint);
  let fill = card;
  let stroke = embed ? withAlpha(base, 0.65) : border;
  let tint = withAlpha(base, FAR_TINT);
  let accent: number | null = embed ? null : base;
  let rowName = nameColor;
  let rowNullable = nullableColor;
  let titleColor = nameColor;
  if (mark) {
    const mc = rgba(theme.diff[mark.mark]);
    fill = mixColor(card, mc, MARK_FILL);
    stroke = mc;
    tint = withAlpha(mc, MARK_TINT);
    if (accent !== null) accent = mc;
    head = mixColor(head, mc, mark.mark === "removed" ? 0.3 : 0.18);
    if (mark.mark === "removed") rowName = rowNullable = titleColor = typeColor;
  }
  return { base, head, fill, stroke, tint, accent, rowName, rowNullable, titleColor };
}

/** Parent table of every embedded table (through embedding refs). */
export function embedParents(schema: Schema): Map<number, number> {
  const parent = new Map<number, number>();
  for (const r of schema.refs) if (r.kind === "embedding") parent.set(r.to.table, r.from.table);
  return parent;
}

/**
 * `highlights` (visual diff, by table id) marks tables: the card is tinted and outlined in the mark's color, a tag
 * ("new", "changed", "removed") sits in the header, changed columns get a colored row band, and the far-zoom tint
 * uses the mark color. Removed tables are drawn dimmed. Unmarked tables are drawn as usual.
 *
 * Per table, in this order (the shadow is in its own layer): the card (one rect: body, header tint, accent strip and
 * the hairline under the header, all done by the shader), row hairlines (one rect, patterned in the shader), diff
 * bands, outline (the border, dashed for embeds; the shader adds the selection ring).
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
    for (const c of t.columns) chars += c.name.length + c.ty.text.length + 2;
  }
  const b = new Builder(atlas, chars);
  const sb = new Builder(atlas, 1); // shadows: one layer under all cards, so they never fall on a neighbor
  const n = tables.length;
  const sizes = new Float32Array(n * 2);
  const rectStart = new Uint32Array(n + 1);
  const glyphStart = new Uint32Array(n + 1);
  const labelStart = new Uint32Array(n + 1);
  const kindColor = rgba(theme.muted);
  const typeColor = rgba(theme.muted);
  const embeddedColor = rgba(theme.embedded);
  const dotColor = rgba(theme.selection, 0.7);
  const dividerColor = rgba(theme.divider);
  const shadowColor = rgba("#000000", theme.shadow);
  const pkColor = rgba(theme.pk);
  const fkColor = rgba(theme.fk);
  const farColor = rgba(theme.text);
  const white = rgba("#ffffff");
  const none = 0;
  const parent = embedParents(schema);

  for (let s = 0; s < n; s++) {
    const ti = tables[s]!;
    const t = schema.tables[ti]!;
    const embed = t.kind === "embed";
    const w = allSizes[ti * 2]!;
    const h = allSizes[ti * 2 + 1]!;
    sizes[s * 2] = w;
    sizes[s * 2 + 1] = h;
    rectStart[s] = b.rects.count;
    glyphStart[s] = b.glyphs.count;
    labelStart[s] = b.labels.count;

    const mark = highlights?.get(t.id);
    const { base, head, fill, stroke, tint, accent, rowName, rowNullable, titleColor } = cardStyle(schema, ti, parent, theme, mark);

    sb.rect(0, SHADOW_DY, w, h, shadowColor, none, RADIUS, s, 0, RECT_SHADOW);
    // One card rect: the shader paints the header (`head`, in the stroke slot), the accent strip (tint rgb) and the
    // hairline under the header, all from the card's own SDF.
    b.rect(0, 0, w, h, fill, head, RADIUS, s, tint, RECT_CARD | (accent !== null ? RECT_ACCENT : 0));
    if (t.columns.length > 1) b.rect(PAD, HEADER, w - 2 * PAD, ROW * t.columns.length, dividerColor, none, 0, s, 0, RECT_ROWS);

    const mid = HEADER / 2;
    let titleX = PAD;
    if (embed) {
      const iconColor = theme.dark ? mixColor(base, white, 0.4) : base;
      b.text(String.fromCodePoint(ICON_BRACES), PAD, mid - EMBED_ICON_PX / 2, EMBED_ICON_PX, 0, iconColor, s);
      titleX += ICON_COL;
    }
    let right = w - PAD;
    if (t.note) {
      b.text(String.fromCodePoint(ICON_BUBBLE), w - PAD - 5 - BUBBLE_PX / 2, mid - BUBBLE_PX / 2, BUBBLE_PX, 0, typeColor, s);
      right -= NOTE_W;
    }
    let titleMax = right - titleX;
    const kind = KIND_LABEL[t.kind];
    if (kind) {
      const kw = measureText(atlas, kind, KIND_PX, 0);
      right -= kw;
      b.text(kind, right, mid + BASE.kind, KIND_PX, 0, kindColor, s);
      titleMax -= kw + PAD;
      right -= PAD;
    }
    if (mark) {
      const tag = MARK_TEXT[mark.mark]!;
      const tw = measureText(atlas, tag, KIND_PX, 1);
      b.text(tag, right - tw, mid + BASE.kind, KIND_PX, 1, rgba(theme.diff[mark.mark]), s);
      titleMax -= tw + PAD;
    }
    b.text(b.fit(localName(t), titleMax, TITLE_PX, 1), titleX, mid + BASE.title, TITLE_PX, 1, titleColor, s);

    // Far zoom: the title centered on the card, enlarged up to FAR_TITLE_FILL of its width.
    const farMax = w * FAR_TITLE_FILL;
    const farTitle = b.fit(localName(t), farMax, TITLE_PX, 1);
    const farW = b.fitted;
    b.label(farTitle, w / 2, h / 2, -farW / 2, TITLE_PX * 0.35, TITLE_PX, 1, farColor, s, FAR_TITLE_MIN_PX, Math.max(1, farMax / farW), 0, FAR_ZOOM);

    if (t.columns.length === 0) b.text("no fields", PAD + ICON_COL, HEADER + ROW / 2 + 4, ROW_PX, 0, typeColor, s);
    t.columns.forEach((c, i) => {
      const top = HEADER + i * ROW;
      const rmid = top + ROW / 2;
      const cm = mark?.columns.get(c.name);
      if (cm) {
        // An added or changed column: a colored band over the row with a solid edge on the left.
        const cc = cm === "added" ? theme.diff.added : theme.diff.modified;
        b.rect(1, top, w - 2, ROW, rgba(cc, COLUMN_BAND), none, 0, s);
        b.rect(1, top, 3, ROW, rgba(cc), none, 0, s);
      }
      const icon = columnIcon(c);
      if (icon !== null) {
        const color = c.pk ? pkColor : c.fk ? fkColor : embeddedColor;
        b.text(String.fromCodePoint(icon), PAD, rmid - ICON_PX / 2, ICON_PX, 0, color, s);
      }
      // Type, right-aligned, at most 55% of the room right of the gutter.
      const typeMax = (w - 2 * PAD - ICON_COL) * 0.55;
      const ty = b.fit(c.ty.text, typeMax, TYPE_PX, 2);
      const typeW = b.fitted;
      b.text(ty, w - PAD - typeW, rmid + BASE.type, TYPE_PX, 2, c.embed !== null ? embeddedColor : typeColor, s);
      // Name, then a dot when the column has a note. Nullable columns are a bit lighter.
      const weight: Weight = c.pk ? 1 : 0;
      const nameX = PAD + ICON_COL;
      const maxName = w - PAD - typeW - nameX - 10 - (c.note ? 8 : 0);
      const name = b.fit(c.name, Math.max(0, maxName), ROW_PX, weight);
      const nameW = b.fitted;
      b.text(name, nameX, rmid + BASE.name, ROW_PX, weight, c.not_null || c.pk ? rowName : rowNullable, s);
      if (c.note) b.text(String.fromCodePoint(ICON_DOT), nameX + nameW + 4 + 1.5 - DOT_PX / 2, rmid - DOT_PX / 2, DOT_PX, 0, dotColor, s);
    });
    b.rect(0, 0, w, h, none, stroke, RADIUS, s, 0, embed ? RECT_DASHED : 0);
  }
  rectStart[n] = b.rects.count;
  glyphStart[n] = b.glyphs.count;
  labelStart[n] = b.labels.count;
  return { tables, sizes, shadows: sb.rects, rects: b.rects, glyphs: b.glyphs, labels: b.labels, rectStart, glyphStart, labelStart };
}

export const GROUP_PADDING = 28;
export const GROUP_TITLE = 30;

function clampK(k: number): number {
  return Math.min(GROUP_TITLE_MAX_K, Math.max(1, k));
}

export interface GroupBox {
  name: string;
  /** The group's own color, if it has one. */
  color: string | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The box of every group that has a table among `tables`: the members' bounds plus padding and room for the title. */
export function groupBoxes(schema: Schema, tables: ArrayLike<number>, positions: ArrayLike<number>, sizes: ArrayLike<number>): GroupBox[] {
  const slotOf = new Map<number, number>();
  for (let s = 0; s < tables.length; s++) slotOf.set(tables[s]!, s);
  const out: GroupBox[] = [];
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
      x1 = Math.max(x1, x + sizes[s * 2]!);
      y1 = Math.max(y1, y + sizes[s * 2 + 1]!);
    }
    if (x0 === Infinity) continue;
    out.push({ name: g.name, color: g.color, x0: x0 - GROUP_PADDING, y0: y0 - GROUP_PADDING - GROUP_TITLE, x1: x1 + GROUP_PADDING, y1: y1 + GROUP_PADDING });
  }
  return out;
}

/** Fill / outline opacity and corner radius of a group box. */
export const GROUP_FILL = 0.07;
export const GROUP_STROKE = 0.55;
export const GROUP_RADIUS = 12;
/** The group title hangs from the top-left corner: inset and baseline offset from the box's top. */
export const GROUP_TITLE_X = 14;
export const GROUP_TITLE_BASE = 24;

/** Group boxes around their member tables, in world coordinates. Rebuilt whenever tables move. */
export function buildGroups(
  schema: Schema,
  scene: Scene,
  positions: Float32Array,
  atlas: GlyphSource,
  theme: Theme,
): { rects: Instances; labels: Instances } {
  const b = new Builder(atlas);
  for (const g of groupBoxes(schema, scene.tables, positions, scene.sizes)) {
    const { x0, y0, x1, y1 } = g;
    const color = g.color ?? theme.group;
    b.rect(x0, y0, x1 - x0, y1 - y0, rgba(color, GROUP_FILL), rgba(color, GROUP_STROKE), GROUP_RADIUS, NO_SLOT);
    // The title hangs from the top-left corner and grows from it, up to the box width.
    const title = b.fit(g.name, Math.max(1, x1 - x0 - 28), GROUP_TITLE_PX, 1);
    const maxK = clampK((x1 - x0 - 28) / Math.max(1, b.fitted));
    b.label(title, x0 + GROUP_TITLE_X, y0 + 10, 0, 14, GROUP_TITLE_PX, 1, rgba(color), NO_SLOT, GROUP_TITLE_MIN_PX, maxK, 0, Infinity);
  }
  return { rects: b.rects, labels: b.labels };
}

/** Y of the attachment point of a line end inside the card: the first column's row, or the header center. */
export function endpointRow(schema: Schema, e: Endpoint): number {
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

/** Row band of a selected relationship: inset from the card edge, and its corner radius (MongoGram `updateRowHighlights`). */
const BAND_INSET = 3;
const BAND_RADIUS = 5;

/**
 * Accent-tinted bands with a 1 px accent outline over the endpoint rows of ref `ref` (a schema index), attached to
 * the two tables' slots so they follow dragging. `slots[i]` is the table slot of rect `i`. Null when there is nothing to mark.
 */
export function buildRowBands(schema: Schema, scene: Scene, theme: Theme, ref: number): { rects: Instances; slots: number[] } | null {
  const r = schema.refs[ref];
  if (!r) return null;
  const rects = new Instances(RECT_WORDS, 4);
  const slots: number[] = [];
  const fill = rgba(theme.selection, theme.dark ? 0.28 : 0.16);
  const stroke = rgba(theme.selection, 0.6);
  for (const e of [r.from, r.to]) {
    const slot = scene.tables.indexOf(e.table);
    if (slot < 0) continue;
    for (const c of e.columns) {
      if (c >= (schema.tables[e.table]?.columns.length ?? 0)) continue;
      const i = rects.push();
      const { f32, u32 } = rects;
      f32[i] = BAND_INSET;
      f32[i + 1] = HEADER + c * ROW + 1;
      f32[i + 2] = scene.sizes[slot * 2]! - 2 * BAND_INSET;
      f32[i + 3] = ROW - 2;
      u32[i + 4] = fill;
      u32[i + 5] = stroke;
      f32[i + 6] = BAND_RADIUS;
      u32[i + 7] = slot;
      u32[i + 8] = 0;
      u32[i + 9] = 0;
      slots.push(slot);
    }
  }
  return slots.length > 0 ? { rects, slots } : null;
}
