// Options of an image export and the names of exported files.

import type { Scale } from "./tiling";

export type ImageFormat = "png" | "svg";
export type TextFormat = "sql" | "mongoose";

export interface ImageOptions {
  format: ImageFormat;
  /** The whole shown diagram, or only the selected tables (with the lines between them). */
  scope: "all" | "selection";
  /** PNG only: the device pixel ratio the diagram is rendered at. */
  scale: Scale;
  theme: "light" | "dark";
  transparent: boolean;
  /** Comment badges (the counts of open threads). */
  badges: boolean;
}

export const defaultImageOptions = (format: ImageFormat, theme: "light" | "dark"): ImageOptions => ({
  format,
  scope: "all",
  scale: 2,
  theme,
  transparent: false,
  badges: false,
});

/** Empty space around the content, world units (MongoGram's export margin). */
export const EXPORT_PADDING = 48;

/** A file name part: letters, digits, `.`, `_` and `-`; everything else becomes `-`. */
export function slug(s: string): string {
  return (
    s
      .normalize("NFKD")
      .replace(/[^\w.-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "") || "diagram"
  );
}

/** The file name of a path without directories and extension: `db/shop.schm` -> `shop`. */
export function fileStem(path: string): string {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** `<project>-<file-stem>[-r<n>]`: the name of an exported file without its extension. */
export function exportBaseName(project: string, path: string, revision: number | null): string {
  const parts = [slug(project), slug(fileStem(path))];
  if (revision !== null) parts.push(`r${revision}`);
  return parts.join("-");
}

export const EXTENSIONS: Record<ImageFormat | TextFormat, string> = { png: "png", svg: "svg", sql: "sql", mongoose: "models.ts" };

export const exportFileName = (base: string, format: ImageFormat | TextFormat) => `${base}.${EXTENSIONS[format]}`;

/** SVGs of diagrams with more tables than this have no blurred card shadows: a blur over a huge area is slow everywhere. */
export const SHADOW_MAX_TABLES = 300;
