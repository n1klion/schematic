// PNG export with the canvas' own WebGL renderer: the diagram is drawn offscreen at zoom 1 with the device pixel ratio
// set to the export scale (so line widths, markers and shadows look as on a screen of that density), tile by tile.
// Tiles are read back, cut together into strips of whole scanlines and streamed through the PNG encoder, so the picture
// is never one big canvas or bitmap: it is limited by `MAX_PIXELS`, not by the GPU's or the canvas' maximum size.

import type { GlyphAtlas } from "../render/glyphs";
import { buildBadges, placeBadges } from "../render/badges";
import { Renderer } from "../render/renderer";
import { buildGroups, buildLines, buildScene } from "../render/scene";
import type { Theme } from "../render/theme";
import { exportBounds } from "./bounds";
import { PngWriter } from "./png";
import { type DiagramSnapshot } from "./snapshot";
import { TILE_H, TILE_W, type Tile, checkSize, planTiles } from "./tiling";

export interface PngOptions {
  theme: Theme;
  scale: number;
  transparent: boolean;
  badges: boolean;
}

export interface RenderHooks {
  /** Called after every tile with the count of finished tiles. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** The raw bytes of a strip are kept under this many pixels. */
const STRIP_PIXELS = 16_000_000;

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));

function aborted(): Error {
  return new DOMException("Export cancelled", "AbortError");
}

/** Un-premultiplies RGBA in place (the drawing buffer is premultiplied; PNG is not). */
export function unpremultiply(px: Uint8Array, from = 0, to = px.length): void {
  for (let i = from; i < to; i += 4) {
    const a = px[i + 3]!;
    if (a === 255 || a === 0) continue;
    px[i] = Math.min(255, Math.round((px[i]! * 255) / a));
    px[i + 1] = Math.min(255, Math.round((px[i + 1]! * 255) / a));
    px[i + 2] = Math.min(255, Math.round((px[i + 2]! * 255) / a));
  }
}

/**
 * Puts a tile read from the drawing buffer (bottom-up rows, `t.pw` wide) into a strip of the picture (top-down rows,
 * `width` wide) at the tile's column; un-premultiplies when the picture has transparency.
 */
export function copyTile(tile: Uint8Array, t: Pick<Tile, "px" | "pw" | "ph">, strip: Uint8Array, width: number, transparent: boolean): void {
  for (let y = 0; y < t.ph; y++) {
    const from = (t.ph - 1 - y) * t.pw * 4;
    const to = (y * width + t.px) * 4;
    strip.set(tile.subarray(from, from + t.pw * 4), to);
    if (transparent) unpremultiply(strip, to, to + t.pw * 4);
  }
}

export async function renderPng(s: DiagramSnapshot & { atlas: GlyphAtlas }, o: PngOptions, hooks: RenderHooks = {}): Promise<Blob> {
  const bounds = exportBounds(s, { badges: o.badges });
  if (!bounds) throw new Error("Nothing to export: the diagram has no tables.");
  const fit = checkSize(bounds.w, bounds.h, o.scale);
  if (!fit.ok) throw new Error(`The picture would be ${fit.width} x ${fit.height} px (${fit.reason}). Choose a smaller scale or export a selection, or use SVG.`);

  const canvas = document.createElement("canvas");
  const renderer = new Renderer(canvas, s.atlas, o.theme, { alpha: true });
  try {
    renderer.transparent = o.transparent;
    const gl = renderer.gl;
    const scene = buildScene(s.schema, s.tables, s.sizes, s.atlas, o.theme, s.highlights);
    renderer.setScene(scene, s.positions);
    renderer.setGroups(buildGroups(s.schema, scene, s.positions, s.atlas, o.theme));
    renderer.setLines(buildLines(s.schema, scene, o.theme));
    if (o.badges && s.badges.length > 0) renderer.setBadges(buildBadges(placeBadges(s.badges, scene.sizes, s.atlas), s.atlas, o.theme));

    const limit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array));
    const stripRows = Math.max(64, Math.min(TILE_H, Math.floor(STRIP_PIXELS / fit.width)));
    const plan = planTiles(bounds.w, bounds.h, o.scale, Math.min(TILE_W, limit), Math.min(stripRows, limit));
    const bufW = plan.cssTileW * plan.scale;
    const bufH = plan.cssTileH * plan.scale;
    renderer.resize(plan.cssTileW, plan.cssTileH, plan.scale);

    const png = new PngWriter(plan.width, plan.height, 72 * plan.scale);
    const tile = new Uint8Array(bufW * bufH * 4);
    const strip = new Uint8Array(plan.width * bufH * 4);
    try {
      for (let r = 0; r < plan.rows; r++) {
        const first = plan.tiles[r * plan.cols]!;
        for (let c = 0; c < plan.cols; c++) {
          if (hooks.signal?.aborted) throw aborted();
          const t = plan.tiles[r * plan.cols + c]!;
          renderer.render({ x: bounds.x + t.cssX, y: bounds.y + t.cssY, zoom: 1 });
          // Bottom-up rows of the part of the buffer this tile shows (its top-left corner is the buffer's).
          gl.readPixels(0, bufH - t.ph, t.pw, t.ph, gl.RGBA, gl.UNSIGNED_BYTE, tile);
          copyTile(tile, t, strip, plan.width, o.transparent);
          hooks.onProgress?.(r * plan.cols + c + 1, plan.tiles.length);
          await nextTask(); // let the page paint progress and handle Cancel
        }
        await png.writeRows(strip, first.ph);
      }
      return await png.finish();
    } catch (e) {
      await png.abort();
      throw e;
    }
  } finally {
    renderer.dispose();
  }
}
