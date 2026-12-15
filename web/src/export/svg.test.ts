import { describe, expect, it } from "vitest";
import type { Column, Endpoint, Ref, Schema, Table } from "../model";
import { type Glyph, type GlyphSource, SDF_SIZE } from "../render/glyphs";
import { measureTables } from "../render/scene";
import { dark, light } from "../render/theme";
import { contentBounds, exportBounds } from "./bounds";
import { SHADOW_MAX_TABLES } from "./options";
import { buildSvg, esc, num } from "./svg";
import { type DiagramSnapshot, lineGeometry, subsetSnapshot } from "./snapshot";

/** Every glyph advances half an em. */
const atlas: GlyphSource = {
  glyph(): Glyph {
    return { u: 0, v: 0, w: 1, h: 1, left: 0, top: 0, advance: SDF_SIZE / 2 };
  },
};

const col = (name: string, ty = "int", extra: Partial<Column> = {}): Column => ({
  name,
  ty: { text: ty, name: ty, array_dims: 0 },
  pk: false,
  not_null: false,
  unique: false,
  increment: false,
  default: null,
  note: null,
  fk: false,
  embed: null,
  enum_type: null,
  options: [],
  ...extra,
});

const table = (name: string, columns: Column[], extra: Partial<Table> = {}): Table => ({
  id: name,
  database: 0,
  kind: "table",
  schema: null,
  name,
  columns,
  indexes: [],
  color: null,
  note: null,
  query: null,
  owner: null,
  options: [],
  span: { start: 0, end: 0 },
  ...extra,
});

const end = (table: number, cardinality: Endpoint["cardinality"]): Endpoint => ({ table, columns: [0], cardinality });
const ref = (from: Endpoint, to: Endpoint, extra: Partial<Ref> = {}): Ref => ({
  kind: "reference",
  name: null,
  from,
  to,
  on_delete: null,
  on_update: null,
  color: null,
  note: null,
  cross_database: false,
  optional: false,
  ...extra,
});

const schema: Schema = {
  project: null,
  databases: [{ name: "db", engine: "postgres", note: null }],
  tables: [
    table("users", [col("id", "int", { pk: true, not_null: true }), col("name", "text")], { note: "people" }),
    table("posts", [col("id", "int", { pk: true }), col("user_id", "int", { fk: true, note: "owner" }), col("body", "text")]),
    table("meta", [col("k", "text")], { kind: "embed" }),
  ],
  refs: [ref(end(1, "many"), end(0, "one")), ref(end(0, "one"), end(2, "one"), { kind: "embedding" })],
  enums: [],
  groups: [{ name: "Core & <more>", color: null, note: null, tables: [0, 1] }],
  diagrams: [],
  diagnostics: [],
};

const snap = (extra: Partial<DiagramSnapshot> = {}): DiagramSnapshot => ({
  schema,
  tables: Uint32Array.from([0, 1, 2]),
  positions: Float32Array.from([0, 0, 400, 20, 0, 300]),
  sizes: measureTables(schema, atlas),
  atlas,
  highlights: null,
  badges: [],
  ...extra,
});

const opts = { theme: light, transparent: false, badges: false };

describe("buildSvg", () => {
  it("is deterministic and well-formed", () => {
    const a = buildSvg(snap(), opts)!;
    expect(buildSvg(snap(), opts)).toBe(a);
    expect(a.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg ')).toBe(true);
    expect(a.trimEnd().endsWith("</svg>")).toBe(true);
    // Every opened tag is closed: a crude balance check on the non-void elements.
    for (const tag of ["g", "defs", "symbol", "style", "text", "svg"]) {
      expect(a.split(`<${tag}`).length - 1 - (a.split(`<${tag}`).filter((_, i) => i > 0 && /^[a-z]/.test(a.split(`<${tag}`)[i]!)).length)).toBe(a.split(`</${tag}>`).length - 1);
    }
  });

  it("sizes the picture by the content plus the margin", () => {
    const s = snap();
    const b = exportBounds(s, { badges: false })!;
    const svg = buildSvg(s, opts)!;
    expect(svg).toContain(`width="${b.w}" height="${b.h}" viewBox="${b.x} ${b.y} ${b.w} ${b.h}"`);
    const c = contentBounds(s, { badges: false })!;
    expect(b.x).toBeLessThanOrEqual(Math.floor(c.x - 48));
    expect(b.x + b.w).toBeGreaterThanOrEqual(Math.ceil(c.x + c.w + 48));
    expect(c.y).toBeLessThan(0); // the group box reaches above the first card
  });

  it("draws cards, rows, icons, group, lines and markers", () => {
    const svg = buildSvg(snap(), opts)!;
    expect(svg).toMatchSnapshot();
    expect(svg.match(/<g transform="translate\(/g)).toHaveLength(3);
    expect(svg).toContain(">users</text>");
    expect(svg).toContain(">int</text>");
    expect(svg).toContain('id="i-key"'); // primary keys
    expect(svg).toContain('id="i-link"'); // foreign key
    expect(svg).toContain('id="i-note"'); // table note
    expect(svg).toContain('id="i-dot"'); // column note
    expect(svg).toContain('id="i-braces"'); // embed
    expect(svg).toContain('id="m-many"');
    expect(svg).toContain('id="m-one"');
    expect(svg).toContain("Core &amp; &lt;more&gt;");
    expect(svg).toContain('stroke-dasharray:4 3'); // the embed's outline
    expect(svg).toContain('stroke-dasharray:6 4'); // the embedding line
    expect(svg).toContain("font-family:-apple-system");
    expect(svg).toContain("monospace");
  });

  it("reuses classes and icon definitions instead of repeating styles", () => {
    const svg = buildSvg(snap(), opts)!;
    expect(svg.match(/<symbol id="i-key"/g)).toHaveLength(1);
    expect(svg.match(/<use [^>]*#i-key/g)!.length).toBe(2);
    expect(svg).not.toMatch(/style="/);
    expect(svg.match(/\.s\d+\{/g)!.length).toBeLessThan(40);
  });

  it("flips the marker of a line that enters through a left edge", () => {
    // posts (the source) is left of users: it leaves through its right edge and enters users through its left one.
    const s = snap({ positions: Float32Array.from([600, 0, 0, 20, 0, 300]) });
    const g = lineGeometry(s)[0]!;
    expect([g.fromSide, g.toSide]).toEqual([1, -1]);
    expect(buildSvg(s, opts)).toContain("scale(-1 1)");
  });

  it("supports the transparent background and the dark theme", () => {
    const transparent = buildSvg(snap(), { ...opts, transparent: true })!;
    const solid = buildSvg(snap(), opts)!;
    expect(solid).toContain("fill:#eef1f5");
    expect(transparent).not.toContain("fill:#eef1f5");
    const night = buildSvg(snap(), { ...opts, theme: dark })!;
    expect(night).toContain("fill:#12151b");
    expect(night).toContain("fill-opacity:0.45"); // the card shadow
  });

  it("adds comment badges only when asked", () => {
    const badges = [{ slot: 1, column: 1, anchor: { table: "posts", column: "user_id" } as never, count: 120 }];
    const off = buildSvg(snap({ badges }), opts)!;
    const on = buildSvg(snap({ badges }), { ...opts, badges: true })!;
    expect(off).not.toContain("99+");
    expect(on).toContain(">99+</text>");
    expect(on).toContain("text-anchor:middle");
    // The badge sticks out of the card, so the picture grows.
    expect(on.match(/width="(\d+)"/)![1]).not.toBe(off.match(/width="(\d+)"/)![1]);
  });

  it("marks diff highlights", () => {
    const highlights = new Map([["posts", { mark: "modified" as const, columns: new Map([["body", "changed" as const]]), removedColumns: [] }]]);
    const svg = buildSvg(snap({ highlights }), opts)!;
    expect(svg).toContain(">changed</text>");
    expect(svg).toContain(`fill:${"#d08a00"};fill-opacity:0.3`);
  });

  it("drops the shadow layer for very large diagrams", () => {
    expect(buildSvg(snap(), opts)).toContain('filter="url(#shadow)"');
    const n = SHADOW_MAX_TABLES + 1;
    const big: Schema = { ...schema, tables: Array.from({ length: n }, (_, i) => table(`t${i}`, [col("id")])), refs: [], groups: [] };
    const svg = buildSvg(
      { ...snap(), schema: big, tables: Uint32Array.from({ length: n }, (_, i) => i), positions: Float32Array.from({ length: n * 2 }, (_, i) => (i % 2 === 0 ? (i / 2) * 200 : 0)), sizes: measureTables(big, atlas) },
      opts,
    )!;
    expect(svg).not.toContain("<filter");
  });

  it("cuts long names with an ellipsis", () => {
    const long: Schema = { ...schema, tables: [table("x", [col("c".repeat(200), "text")])], refs: [], groups: [] };
    const sizes = measureTables(long, atlas);
    const svg = buildSvg({ ...snap(), schema: long, tables: Uint32Array.from([0]), positions: new Float32Array(2), sizes }, opts)!;
    expect(svg).toContain("…</text>");
    expect(svg).not.toContain("c".repeat(100));
  });

  it("returns null for an empty diagram", () => {
    expect(buildSvg(snap({ tables: new Uint32Array(0), positions: new Float32Array(0) }), opts)).toBeNull();
  });
});

describe("selection", () => {
  it("keeps only the selected tables, their lines and their badges", () => {
    const badges = [
      { slot: 0, column: null, anchor: { table: "users", column: null } as never, count: 1 },
      { slot: 1, column: null, anchor: { table: "posts", column: null } as never, count: 2 },
    ];
    const sub = subsetSnapshot(snap({ badges }), [1, 0, 1]);
    expect([...sub.tables]).toEqual([0, 1]);
    const only = subsetSnapshot(snap({ badges }), [1]);
    expect([...only.tables]).toEqual([1]);
    expect([...only.positions]).toEqual([400, 20]);
    expect(only.badges).toEqual([{ ...badges[1]!, slot: 0 }]);
    expect(lineGeometry(only)).toEqual([]); // the line to users is outside the selection
    expect(lineGeometry(sub)).toHaveLength(1);
    const svg = buildSvg(only, opts)!;
    expect(svg).toContain(">posts</text>");
    expect(svg).not.toContain(">users</text>");
    expect(svg).toContain("Core &amp;"); // the group has a table in the selection: its box is kept
  });
});

describe("helpers", () => {
  it("escapes XML and rounds numbers", () => {
    expect(esc('a&b<c>"d\u0001')).toBe("a&amp;b&lt;c&gt;&quot;d");
    expect(num(1.005)).toBe("1");
    expect(num(2.5)).toBe("2.5");
    expect(num(-0.001)).toBe("0");
  });
});
