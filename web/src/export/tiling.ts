// The plan of a PNG export: how big the picture is and how it is cut into tiles that fit the GPU's drawing buffer.
// Pure arithmetic, no GL: the rasterizer walks the plan, the dialog uses `checkSize` to offer only scales that work.

/** Scales offered for PNG (the device pixel ratio the diagram is rendered at). */
export const SCALES = [1, 2, 3] as const;
export type Scale = (typeof SCALES)[number];

/** Largest picture side, px. */
export const MAX_SIDE = 32768;
/** Largest picture, pixels (a 20000 x 20000 image). Pixels are streamed through the PNG encoder strip by strip, so
 * this is a limit of time and of what viewers can open, not of memory. */
export const MAX_PIXELS = 400_000_000;
/** Preferred tile size, px; clamped to what the GPU allows. */
export const TILE_W = 4096;
export const TILE_H = 1024;

export interface Tile {
  /** Offset of the tile from the content origin, in world units (CSS px at scale 1). */
  cssX: number;
  cssY: number;
  /** Offset and visible size in the picture, px (edge tiles are cropped). */
  px: number;
  py: number;
  pw: number;
  ph: number;
}

export interface TilePlan {
  scale: number;
  /** Size of the picture, px. */
  width: number;
  height: number;
  /** The drawing buffer is `cssTileW * scale` x `cssTileH * scale` px; its camera shows `cssTileW` x `cssTileH` world units. */
  cssTileW: number;
  cssTileH: number;
  cols: number;
  rows: number;
  /** Row-major: the tiles of the first strip, then of the second. */
  tiles: Tile[];
}

export interface SizeCheck {
  ok: boolean;
  width: number;
  height: number;
  pixels: number;
  /** Why it does not fit; empty when `ok`. */
  reason: string;
}

/** The picture is `ceil(cssW * scale)` x `ceil(cssH * scale)` px; does it stay within the limits? */
export function checkSize(cssW: number, cssH: number, scale: number): SizeCheck {
  const width = Math.max(1, Math.ceil(cssW * scale));
  const height = Math.max(1, Math.ceil(cssH * scale));
  const pixels = width * height;
  let reason = "";
  if (width > MAX_SIDE || height > MAX_SIDE) reason = `a side is over ${MAX_SIDE} px`;
  else if (pixels > MAX_PIXELS) reason = `over ${Math.round(MAX_PIXELS / 1e6)} megapixels`;
  return { ok: reason === "", width, height, pixels, reason };
}

/** The largest offered scale at which the picture fits, or 0 when even 1x is too large. */
export function maxScale(cssW: number, cssH: number): number {
  for (let i = SCALES.length - 1; i >= 0; i--) if (checkSize(cssW, cssH, SCALES[i]!).ok) return SCALES[i]!;
  return 0;
}

/**
 * Cuts a `cssW` x `cssH` area (world units) rendered at `scale` into tiles of at most `maxTileW` x `maxTileH` px.
 * Tile sizes are whole world units, so every tile edge lands on a whole pixel and adjacent tiles meet exactly.
 */
export function planTiles(cssW: number, cssH: number, scale: number, maxTileW = TILE_W, maxTileH = TILE_H): TilePlan {
  const width = Math.max(1, Math.ceil(cssW * scale));
  const height = Math.max(1, Math.ceil(cssH * scale));
  const cssTileW = Math.max(1, Math.floor(maxTileW / scale));
  const cssTileH = Math.max(1, Math.floor(maxTileH / scale));
  const tw = cssTileW * scale;
  const th = cssTileH * scale;
  const cols = Math.ceil(width / tw);
  const rows = Math.ceil(height / th);
  const tiles: Tile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = c * tw;
      const py = r * th;
      tiles.push({ cssX: c * cssTileW, cssY: r * cssTileH, px, py, pw: Math.min(tw, width - px), ph: Math.min(th, height - py) });
    }
  }
  return { scale, width, height, cssTileW, cssTileH, cols, rows, tiles };
}
