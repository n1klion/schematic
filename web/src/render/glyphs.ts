// Signed-distance-field glyph atlas: every glyph is rasterized once at a fixed size and drawn at any scale.

import TinySDF from "@mapbox/tiny-sdf";

export const FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif';
export const MONO_FAMILY = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
/** Size glyphs are rasterized at; text of any size is scaled from it. */
export const SDF_SIZE = 32;
const BUFFER = 4;
const RADIUS = 8;
const CUTOFF = 0.25;
const ATLAS = 1024;

/** Regular, bold, monospace (column types). */
export type Weight = 0 | 1 | 2;

/**
 * Vector icons live in the atlas as SDF glyphs under private-use code points, so they are drawn by the glyph
 * shader like text: one color, any size. An icon's glyph box is `SDF_SIZE` square with its top-left at the pen.
 */
export const ICON_KEY = 0xe000;
export const ICON_LINK = 0xe001;
export const ICON_BRACES = 0xe002;
export const ICON_LAYERS = 0xe003;
export const ICON_BUBBLE = 0xe004;
export const ICON_DOT = 0xe005;
const ICON_LAST = 0xe0ff;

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
  private dense: (Glyph | undefined)[][] = [new Array(DENSE), new Array(DENSE), new Array(DENSE)];
  private sparse = [new Map<number, Glyph>(), new Map<number, Glyph>(), new Map<number, Glyph>()];
  private sdf: TinySDF[];
  private x = 0;
  private y = 0;
  private rowHeight = 0;

  constructor() {
    const font = (fontFamily: string, fontWeight: "400" | "600") =>
      new TinySDF({ fontSize: SDF_SIZE, buffer: BUFFER, radius: RADIUS, cutoff: CUTOFF, fontFamily, fontWeight });
    this.sdf = [font(FONT_FAMILY, "400"), font(FONT_FAMILY, "600"), font(MONO_FAMILY, "400")];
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
    const cp = ch.codePointAt(0)!;
    const icon = cp >= ICON_KEY && cp <= ICON_LAST;
    const s = icon ? iconSdf(cp) : this.sdf[weight]!.draw(ch);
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

const SS = 2; // icon supersampling

/** Draws icon `cp` in a 32x32 unit box. */
function drawIcon(ctx: CanvasRenderingContext2D, cp: number) {
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  switch (cp) {
    case ICON_KEY: {
      ctx.beginPath();
      ctx.arc(16, 9, 7, 0, Math.PI * 2);
      ctx.arc(16, 9, 2.8, 0, Math.PI * 2, true);
      ctx.fill("evenodd");
      ctx.fillRect(14.2, 14, 3.6, 17);
      ctx.fillRect(17.5, 21.5, 5, 3.4);
      ctx.fillRect(17.5, 27, 4, 3.4);
      break;
    }
    case ICON_LINK: {
      ctx.lineWidth = 3.6;
      ctx.translate(16, 16);
      ctx.rotate(-Math.PI / 4);
      ctx.beginPath();
      ctx.roundRect(-14, -5.5, 16, 11, 5.5);
      ctx.roundRect(-2, -5.5, 16, 11, 5.5);
      ctx.stroke();
      break;
    }
    case ICON_BRACES: {
      ctx.lineWidth = 3.2;
      for (const m of [1, -1]) {
        const x = (v: number) => (m === 1 ? v : 32 - v);
        ctx.beginPath();
        ctx.moveTo(x(14), 3.5);
        ctx.quadraticCurveTo(x(9.5), 3.5, x(9.5), 8);
        ctx.lineTo(x(9.5), 12.5);
        ctx.quadraticCurveTo(x(9.5), 16, x(5), 16);
        ctx.quadraticCurveTo(x(9.5), 16, x(9.5), 19.5);
        ctx.lineTo(x(9.5), 24);
        ctx.quadraticCurveTo(x(9.5), 28.5, x(14), 28.5);
        ctx.stroke();
      }
      break;
    }
    case ICON_LAYERS: {
      ctx.beginPath();
      ctx.moveTo(16, 3);
      ctx.lineTo(29.5, 10);
      ctx.lineTo(16, 17);
      ctx.lineTo(2.5, 10);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 3.4;
      for (const y of [15.5, 21.5]) {
        ctx.beginPath();
        ctx.moveTo(3.5, y);
        ctx.lineTo(16, y + 6.5);
        ctx.lineTo(28.5, y);
        ctx.stroke();
      }
      break;
    }
    case ICON_BUBBLE: {
      ctx.beginPath();
      ctx.roundRect(2, 3.5, 28, 20, 5);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(8, 22);
      ctx.lineTo(7, 30);
      ctx.lineTo(16, 23);
      ctx.closePath();
      ctx.fill();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillRect(7, 9, 18, 2.6);
      ctx.fillRect(7, 15, 11, 2.6);
      break;
    }
    default:
      ctx.beginPath();
      ctx.arc(16, 16, 8, 0, Math.PI * 2);
      ctx.fill();
  }
}

interface IconRaster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  glyphWidth: number;
  glyphHeight: number;
  glyphLeft: number;
  glyphTop: number;
  glyphAdvance: number;
}

/** Rasterizes an icon and turns it into a signed distance field with the encoding of tiny-sdf. */
function iconSdf(cp: number): IconRaster {
  const size = SDF_SIZE + 2 * BUFFER;
  const big = size * SS;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = big;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(SS, SS);
  ctx.translate(BUFFER, BUFFER);
  drawIcon(ctx, cp);
  const alpha = ctx.getImageData(0, 0, big, big).data;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < big && y < big && alpha[(y * big + x) * 4 + 3]! >= 128;
  const out = new Uint8ClampedArray(size * size);
  const reach = RADIUS * SS;
  for (let cy = 0; cy < size; cy++) {
    for (let cx = 0; cx < size; cx++) {
      const px = cx * SS + SS / 2 - 0.5;
      const py = cy * SS + SS / 2 - 0.5;
      const here = inside(Math.round(px), Math.round(py));
      let best = reach * reach;
      const x0 = Math.round(px);
      const y0 = Math.round(py);
      for (let y = y0 - reach; y <= y0 + reach; y++) {
        for (let x = x0 - reach; x <= x0 + reach; x++) {
          if (inside(x, y) === here) continue;
          const d = (x - px) * (x - px) + (y - py) * (y - py);
          if (d < best) best = d;
        }
      }
      // Pixel centers are half a (supersampled) pixel away from the edge between inside and outside.
      const dist = Math.max(0, Math.sqrt(best) - 0.5) / SS;
      const signed = here ? -dist : dist;
      out[cy * size + cx] = Math.max(0, Math.min(255, Math.round(255 * (1 - (signed / RADIUS + CUTOFF)))));
    }
  }
  return { data: out, width: size, height: size, glyphWidth: SDF_SIZE, glyphHeight: SDF_SIZE, glyphLeft: 0, glyphTop: 0, glyphAdvance: SDF_SIZE };
}
