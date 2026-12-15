// Colors of the canvas. Values are CSS hex colors (#rgb, #rrggbb, #rrggbbaa).

export interface Theme {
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
  group: string;
  /** Visual diff of a proposal: added, modified and removed tables. */
  diff: { added: string; modified: string; removed: string };
  /** Relationship line colors. */
  line: { reference: string; embedding: string; lineage: string; crossDatabase: string };
  header: Record<string, string>;
}

export const light: Theme = {
  background: "#f4f5f7",
  card: "#ffffff",
  border: "#d3d7de",
  selection: "#2f6feb",
  comment: "#d9480f",
  title: "#ffffff",
  kind: "#ffffffb3",
  text: "#1f2328",
  muted: "#6e7781",
  group: "#6e7781",
  diff: { added: "#1a9a47", modified: "#d08a00", removed: "#d1242f" },
  line: { reference: "#8b949e", embedding: "#5f9e78", lineage: "#8a5cc4", crossDatabase: "#d97706" },
  header: {
    postgres: "#336791",
    mongodb: "#1f8a4c",
    clickhouse: "#b7791f",
    embed: "#5f9e78",
    view: "#6b55a8",
    materialized_view: "#8a5cc4",
    dictionary: "#2f7f8a",
  },
};

export const dark: Theme = {
  background: "#1b1d21",
  card: "#25282d",
  border: "#3a3f47",
  selection: "#5b9bff",
  comment: "#e8590c",
  title: "#ffffff",
  kind: "#ffffffb3",
  text: "#e6e8eb",
  muted: "#9aa1ab",
  group: "#9aa1ab",
  diff: { added: "#3fb950", modified: "#e3a81c", removed: "#f85149" },
  line: { reference: "#8b949e", embedding: "#6fbf8f", lineage: "#a98be0", crossDatabase: "#f0a030" },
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
