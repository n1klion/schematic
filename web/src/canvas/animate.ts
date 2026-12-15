// Pure helpers for animating tables to new positions (the Arrange action).

import type { Camera } from "../render/renderer";

/** Duration of the move of tables to an arranged layout, ms. */
export const ARRANGE_MS = 250;

/** Fast start, soft landing: 0 at 0, 1 at 1. Input is clamped to [0, 1]. */
export function easeOutCubic(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

/** Eased progress of an animation that started `elapsed` ms ago. */
export function progress(elapsed: number, duration = ARRANGE_MS): number {
  return duration <= 0 ? 1 : easeOutCubic(elapsed / duration);
}

/** Writes the positions `from` -> `to` at eased progress `e` (0..1) into `out` and returns it. At 1 the result is exactly
 * `to`, so an animation ends where the layout says. */
export function interpolate(from: ArrayLike<number>, to: ArrayLike<number>, e: number, out: Float32Array): Float32Array {
  for (let i = 0; i < out.length; i++) {
    const a = from[i]!;
    const b = to[i]!;
    out[i] = e >= 1 ? b : a + (b - a) * e;
  }
  return out;
}

/** Linear blend of two cameras at progress `e`; the zoom is blended in log space so zooming feels even. */
export function lerpCamera(a: Camera, b: Camera, e: number): Camera {
  if (e >= 1) return b;
  return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, zoom: a.zoom * Math.pow(b.zoom / a.zoom, e) };
}

/** The camera that shows the world rectangle centered in a `width` x `height` viewport with `pad` px around it. The zoom
 * stays within `[minZoom, maxZoom]`. */
export function fitCamera(
  bounds: { x0: number; y0: number; x1: number; y1: number },
  width: number,
  height: number,
  limits: { minZoom: number; maxZoom: number; pad?: number },
): Camera {
  const pad = limits.pad ?? 80;
  const fit = Math.min(width / (bounds.x1 - bounds.x0 + 2 * pad), height / (bounds.y1 - bounds.y0 + 2 * pad));
  const zoom = Math.min(limits.maxZoom, Math.max(limits.minZoom, fit));
  return { zoom, x: (bounds.x0 + bounds.x1) / 2 - width / zoom / 2, y: (bounds.y0 + bounds.y1) / 2 - height / zoom / 2 };
}
