// Colors of the canvas. Values are CSS hex colors (#rgb, #rrggbb, #rrggbbaa).

export interface Theme {
  dark: boolean;
  background: string;
  card: string;
  border: string;
  selection: string;
  /** Comment badges. */
  comment: string;
  title: string;
  kind: string;
  text: string;
  muted: string;
  /** Hairlines between rows. */
  divider: string;
  /** Key icon of a primary key, link icon of a foreign key. */
  pk: string;
  fk: string;
  /** Embedded-document fields and their types. */
  embedded: string;
  /** Card shadow opacity (0..1). */
  shadow: number;
  group: string;
  /** Visual diff of a proposal: added, modified and removed tables. */
  diff: { added: string; modified: string; removed: string };
  /** Relationship line colors. */
  line: { reference: string; embedding: string; lineage: string; crossDatabase: string };
  header: Record<string, string>;
}

const NEUTRAL = "#5e6b7d";

export const light: Theme = {
  dark: false,
  // Colors and the card look are ported from MongoGram's Theme.swift (light).
  background: "#f4f5f7",
  card: "#ffffff",
  border: "#dde1e6",
  selection: "#2f6feb",
  comment: "#d9480f",
  title: "#ffffff",
  kind: "#ffffffb3",
  text: "#1d2129",
  muted: "#7a828e",
  divider: "#eef0f3",
  pk: "#d99a0b",
  fk: "#5b8def",
  embedded: "#0e8f7e",
  shadow: 0.1,
  group: "#6e7781",
  diff: { added: "#1a9a47", modified: "#d08a00", removed: "#d1242f" },
  line: { reference: "#a3abb7", embedding: "#0e8f7ebf", lineage: "#8a5cc4", crossDatabase: "#d97706" },
  /** Tables without a color of their own get the neutral header (MongoGram `Palette.neutral`). */
  header: {
    postgres: NEUTRAL,
    mongodb: NEUTRAL,
    clickhouse: NEUTRAL,
    embed: NEUTRAL,
    view: "#6b55a8",
    materialized_view: "#8a5cc4",
    dictionary: "#2f7f8a",
  },
};

export const dark: Theme = {
  dark: true,
  background: "#15171c",
  card: "#1f2229",
  border: "#30343d",
  selection: "#5b9bff",
  comment: "#e8590c",
  title: "#ffffff",
  kind: "#ffffffb3",
  text: "#e7e9ee",
  muted: "#8a92a0",
  divider: "#292d35",
  pk: "#f2b84b",
  fk: "#7ea6f5",
  embedded: "#3cc8b4",
  shadow: 0.45,
  group: "#9aa1ab",
  diff: { added: "#3fb950", modified: "#e3a81c", removed: "#f85149" },
  line: { reference: "#58606e", embedding: "#3cc8b4bf", lineage: "#a98be0", crossDatabase: "#f0a030" },
  header: light.header,
};

/** Parses a hex color into RGBA bytes packed little-endian (r in the low byte), as the shaders read them. */
export function rgba(hex: string | undefined, alpha = 1): number {
  let h = (hex ?? "#888").replace("#", "");
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return rgba("#888", alpha);
  const a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) : 255;
  return ((n >> 16) | (((n >> 8) & 255) << 8) | ((n & 255) << 16) | (Math.round(a * alpha) << 24)) >>> 0;
}

/** The same color as a premultiplied `[r, g, b, a]` in 0..1, for `gl.clearColor`. */
export function rgbaFloat(hex: string): [number, number, number, number] {
  const c = rgba(hex);
  const a = (c >>> 24) / 255;
  return [((c & 255) / 255) * a, (((c >> 8) & 255) / 255) * a, (((c >> 16) & 255) / 255) * a, a];
}
