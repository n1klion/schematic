// The image exporters, loaded on demand (`import("./image")`): they stay out of the main bundle.

import type { GlyphAtlas } from "../render/glyphs";
import { dark, light } from "../render/theme";
import type { ImageOptions } from "./options";
import { renderPng } from "./raster";
import { type DiagramSnapshot, scoped } from "./snapshot";
import { buildSvg } from "./svg";

export interface ImageRequest {
  /** The diagram as shown; `selected` are the slots of the selection (used when `options.scope` is "selection"). */
  snapshot: DiagramSnapshot & { atlas: GlyphAtlas };
  selected: number[];
  options: ImageOptions;
  title?: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** Renders the image; rejects with an `AbortError` when `signal` aborts, and with a message for a picture too large. */
export async function exportImage(r: ImageRequest): Promise<Blob> {
  const { options: o } = r;
  const theme = o.theme === "dark" ? dark : light;
  const snapshot = scoped(r.snapshot, r.selected, o.scope);
  if (o.format === "svg") {
    const svg = buildSvg(snapshot, { theme, transparent: o.transparent, badges: o.badges, title: r.title });
    if (svg === null) throw new Error("Nothing to export: the diagram has no tables.");
    return new Blob([svg], { type: "image/svg+xml" });
  }
  return renderPng(snapshot, { theme, scale: o.scale, transparent: o.transparent, badges: o.badges }, { onProgress: r.onProgress, signal: r.signal });
}
