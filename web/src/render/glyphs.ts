// Signed-distance-field glyph atlas: every glyph is rasterized once at a fixed size and drawn at any scale.

import TinySDF from "@mapbox/tiny-sdf";

export const FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif';
/** Size glyphs are rasterized at; text of any size is scaled from it. */
export const SDF_SIZE = 32;
const BUFFER = 4;
const ATLAS = 1024;

export type Weight = 0 | 1; // regular, bold

export interface Glyph {
  /** Atlas rectangle, in texels. */
  u: number;
  v: number;
  w: number;
  h: number;
  /** Quad offset from the pen position on the baseline, in SDF_SIZE pixels. */
  left: number;
  top: number;
  advance: number;
}

/** What scene building needs from an atlas; tests supply a fake one. */
export interface GlyphSource {
  glyph(cp: number, weight: Weight): Glyph;
}

/** Width of `text` in pixels at font size `px`. */
export function measureText(src: GlyphSource, text: string, px: number, weight: Weight): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;
    w += src.glyph(cp, weight).advance;
  }
  return (w * px) / SDF_SIZE;
}

const DENSE = 256;

export class GlyphAtlas implements GlyphSource {
  readonly size = ATLAS;
  readonly data = new Uint8Array(ATLAS * ATLAS);
  /** Bumped whenever glyphs are added; the renderer re-uploads the texture when it changes. */
  version = 0;
  /** Per weight: dense table for code points below DENSE, map for the rest. */
  private dense: (Glyph | undefined)[][] = [new Array(DENSE), new Array(DENSE)];
  private sparse = [new Map<number, Glyph>(), new Map<number, Glyph>()];
  private sdf: TinySDF[];
  private x = 0;
  private y = 0;
  private rowHeight = 0;

  constructor() {
    this.sdf = (["400", "600"] as const).map(
      (fontWeight) => new TinySDF({ fontSize: SDF_SIZE, buffer: BUFFER, radius: 8, cutoff: 0.25, fontFamily: FONT_FAMILY, fontWeight }),
    );
  }

  glyph(cp: number, weight: Weight): Glyph {
    if (cp < DENSE) {
      const row = this.dense[weight]!;
      return row[cp] ?? (row[cp] = this.add(String.fromCodePoint(cp), weight));
    }
    const map = this.sparse[weight]!;
    let g = map.get(cp);
    if (!g) {
      g = this.add(String.fromCodePoint(cp), weight);
      map.set(cp, g);
    }
    return g;
  }

  /** Width of `text` in pixels at font size `px`. */
  measure(text: string, px: number, weight: Weight): number {
    return measureText(this, text, px, weight);
  }

  private add(ch: string, weight: Weight): Glyph {
    const s = this.sdf[weight]!.draw(ch);
    const g: Glyph = { u: 0, v: 0, w: s.width, h: s.height, left: s.glyphLeft - BUFFER, top: -s.glyphTop - BUFFER, advance: s.glyphAdvance };
    if (s.glyphWidth === 0 || s.glyphHeight === 0) return { ...g, w: 0, h: 0 };
    if (this.x + s.width > ATLAS) {
      this.x = 0;
      this.y += this.rowHeight + 1;
      this.rowHeight = 0;
    }
    if (this.y + s.height > ATLAS) {
      // Out of space: render nothing rather than garbage. A real schema uses a few hundred distinct glyphs.
      return { ...g, w: 0, h: 0 };
    }
    g.u = this.x;
    g.v = this.y;
    for (let row = 0; row < s.height; row++) {
      this.data.set(s.data.subarray(row * s.width, (row + 1) * s.width), (this.y + row) * ATLAS + this.x);
    }
    this.x += s.width + 1;
    this.rowHeight = Math.max(this.rowHeight, s.height);
    this.version++;
    return g;
  }
}
