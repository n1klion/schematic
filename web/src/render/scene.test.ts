import { describe, expect, it } from "vitest";
import type { Column, Endpoint, Ref, Schema, Table } from "../model";
import { type Glyph, type GlyphSource, ICON_BRACES, ICON_BUBBLE, ICON_DOT, ICON_KEY, ICON_LAYERS, ICON_LINK, SDF_SIZE } from "./glyphs";
import {
  FAR_TINT,
  FAR_ZOOM,
  GLYPH_WORDS,
  GROUP_PADDING,
  GROUP_TITLE,
  HEADER,
  ICON_COL,
  LINE_DASHED,
  LINE_FROM_MANY,
  LINE_TO_ONE,
  LABEL_WORDS,
  MARK_TINT,
  LINE_WORDS,
  NO_SLOT,
  PAD,
  RECT_DASHED,
  RECT_ROWS,
  RECT_SHADOW,
  RECT_WORDS,
  ROW,
  buildGroups,
  buildLines,
  buildScene,
  columnIcon,
  headerTextColor,
  measureTables,
} from "./scene";
import type { Highlights } from "./highlights";
import { dark, light, rgba } from "./theme";

/** Monospace fake: every glyph advances `SDF_SIZE / 2` (half an em) and has a 1x1 atlas rect. */
const atlas: GlyphSource = {
  glyph(): Glyph {
    return { u: 0, v: 0, w: 1, h: 1, left: 0, top: 0, advance: SDF_SIZE / 2 };
  },
};
/** Width of one character at `px`. */
const cw = (px: number) => px / 2;

const col = (name: string, ty = "int", pk = false): Column => ({
  name,
  ty: { text: ty, name: ty, array_dims: 0 },
  pk,
  not_null: false,
  unique: false,
  increment: false,
  default: null,
  note: null,
  fk: false,
  embed: null,
  enum_type: null,
  options: [],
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

const schemaOf = (tables: Table[], groups: Schema["groups"] = []): Schema => ({
  project: null,
  databases: [{ name: "db", engine: "postgres", note: null }],
  tables,
  refs: [],
  enums: [],
  groups,
  diagrams: [],
  diagnostics: [],
});

const small = schemaOf([
  table("a", [col("id", "int", true), col("name", "text")]),
  table("b", []),
  table("c", [col("x"), col("y"), col("z")], { kind: "view" }),
]);

describe("measureTables", () => {
  it("clamps width to 160..420 and sets height from the column count", () => {
    const wide = table("w", [col("c".repeat(80), "text")]);
    const s = schemaOf([...small.tables, wide]);
    const sizes = measureTables(s, atlas);
    expect(sizes.length).toBe(8);
    expect(sizes[0]).toBe(160);
    expect(sizes[1]).toBe(HEADER + ROW * 2);
    expect(sizes[3]).toBe(HEADER + ROW); // no columns still reserves one row
    expect(sizes[5]).toBe(HEADER + ROW * 3);
    expect(sizes[6]).toBe(420);
  });

  it("grows between the limits with the widest row", () => {
    // Icon gutter, 20 name chars at 11px, 22 spacing, 4 type chars at 10px, padding on both sides.
    const s = schemaOf([table("t", [col("n".repeat(20), "text")])]);
    expect(measureTables(s, atlas)[0]).toBe(Math.ceil(ICON_COL + 20 * cw(11) + 22 + 4 * cw(10) + 2 * PAD));
  });
});

describe("buildScene", () => {
  const sizes = measureTables(small, atlas);
  const slots = new Uint32Array([2, 0, 1]); // slot order differs from schema order

  it("keeps the native metrics (MongoGram Metrics)", () => {
    expect([HEADER, ROW, PAD, ICON_COL]).toEqual([27, 18, 8, 15]);
  });

  it("keeps slot ranges monotonic: body, two header rects, hairlines (2+ columns), outline per table", () => {
    const sc = buildScene(small, slots, sizes, atlas, light);
    expect(sc.rectStart.length).toBe(4);
    expect(sc.glyphStart.length).toBe(4);
    for (let s = 0; s < 3; s++) {
      expect(sc.rectStart[s + 1]! - sc.rectStart[s]!).toBe([5, 5, 4][s]!);
      expect(sc.glyphStart[s + 1]!).toBeGreaterThanOrEqual(sc.glyphStart[s]!);
    }
    expect(sc.rectStart[0]).toBe(0);
    expect(sc.rectStart[3]).toBe(sc.rects.count);
    expect(sc.glyphStart[3]).toBe(sc.glyphs.count);
    expect(sc.sizes[0]).toBe(sizes[4]); // slot 0 is table 2
    expect(sc.sizes[1]).toBe(sizes[5]);
  });

  it("emits a glyph per visible character", () => {
    const sc = buildScene(small, slots, sizes, atlas, light);
    // slot 1 is table "a": title "a" + key icon + "id" + "int" + "name" + "text"
    expect(sc.glyphStart[2]! - sc.glyphStart[1]!).toBe(1 + 1 + 2 + 3 + 4 + 4);
    // slot 2 is table "b" with no columns and no kind label: title and the "no fields" hint
    expect(sc.glyphStart[3]! - sc.glyphStart[2]!).toBe(1 + "no fields".length);
  });

  it("truncates long text with an ellipsis inside the card", () => {
    const long = schemaOf([table("t", [col("c".repeat(100), "int")]), table("t".repeat(100), [])]);
    const sz = measureTables(long, atlas);
    const sc = buildScene(long, new Uint32Array([0, 1]), sz, atlas, light);
    // Title of the second table: width 420, max title width 404 (padding both sides) at 12px.
    const titleGlyphs = sc.glyphStart[2]! - sc.glyphStart[1]! - "no fields".length;
    expect(titleGlyphs).toBe(Math.floor(404 / cw(12))); // chars + ellipsis, ellipsis taking one slot
    // Every glyph's right edge stays within the card.
    for (let s = 0; s < 2; s++) {
      const w = sc.sizes[s * 2]!;
      for (let g = sc.glyphStart[s]!; g < sc.glyphStart[s + 1]!; g++) {
        const x = sc.glyphs.f32[g * GLYPH_WORDS]!;
        const scale = sc.glyphs.f32[g * GLYPH_WORDS + 2]!;
        expect(x + (SDF_SIZE / 2) * scale).toBeLessThanOrEqual(w + 1e-6);
      }
    }
    // The truncated column name is shorter than the original 100 chars and ends with the ellipsis glyph.
    const colGlyphs = sc.glyphStart[1]! - sc.glyphStart[0]! - 1 - 3; // minus title "t" and type "int"
    expect(colGlyphs).toBeLessThan(100);
    expect(colGlyphs).toBeGreaterThan(1);
  });
});

/** Records which code points are drawn. */
function recording() {
  const seen: number[] = [];
  const src: GlyphSource = {
    glyph(cp) {
      seen.push(cp);
      return { u: 0, v: 0, w: 1, h: 1, left: 0, top: 0, advance: SDF_SIZE / 2 };
    },
  };
  return { seen, src };
}

describe("card style", () => {
  it("picks the gutter icon by column kind", () => {
    expect(columnIcon({ ...col("id", "int", true), fk: true })).toBe(ICON_KEY); // a key wins over a link
    expect(columnIcon({ ...col("u"), fk: true })).toBe(ICON_LINK);
    expect(columnIcon({ ...col("doc", "inner"), embed: 1 })).toBe(ICON_BRACES);
    expect(columnIcon({ ...col("docs", "[inner]"), embed: 1, ty: { text: "[inner]", name: "inner", array_dims: 1 } })).toBe(ICON_LAYERS);
    expect(columnIcon(col("plain"))).toBeNull();
  });

  const iconsOf = (t: Table[], refs: Ref[] = []) => {
    const s = { ...schemaOf(t), refs };
    const { seen, src } = recording();
    buildScene(s, Uint32Array.from(t, (_, i) => i), measureTables(s, src), src, light);
    return new Set(seen.filter((cp) => cp >= 0xe000));
  };

  it("draws icons for key, link, embedded document, array, note dot and comment bubble", () => {
    const icons = iconsOf([
      table(
        "t",
        [
          col("id", "int", true),
          { ...col("u"), fk: true },
          { ...col("d", "e"), embed: 1 },
          { ...col("ds", "[e]"), embed: 1, ty: { text: "[e]", name: "e", array_dims: 1 } },
          { ...col("n"), note: "hi" },
        ],
        { note: "table note" },
      ),
      table("e", [col("x")], { kind: "embed" }),
    ]);
    expect(icons).toEqual(new Set([ICON_KEY, ICON_LINK, ICON_BRACES, ICON_LAYERS, ICON_DOT, ICON_BUBBLE]));
    expect(iconsOf([table("plain", [col("a"), col("b")])]).size).toBe(0);
  });

  it("draws embeds with a dashed outline, a tinted header and the braces icon", () => {
    const s = schemaOf([table("t", [{ ...col("d", "e"), embed: 1 }], { color: "#3e63dd" }), table("e", [col("x"), col("y")], { kind: "embed" })]);
    s.refs = [ref(end(0, [0]), end(1), { kind: "embedding" })];
    const sc = buildScene(s, new Uint32Array([0, 1]), measureTables(s, atlas), atlas, light);
    const flags = (r: number) => sc.rects.u32[r * RECT_WORDS + 9]!;
    const outlineOf = (slot: number) => sc.rectStart[slot + 1]! - 1;
    expect(flags(outlineOf(0))).toBe(0);
    expect(flags(outlineOf(1))).toBe(RECT_DASHED);
    // The embed inherits the color of the table that embeds it: a 20% tint over the card for the header.
    const head = sc.rectStart[1]! + 1;
    expect(sc.rects.u32[head * RECT_WORDS + 4]).not.toBe(rgba("#3e63dd"));
    expect(sc.rects.u32[(outlineOf(1)) * RECT_WORDS + 5]! & 0xffffff).toBe(rgba("#3e63dd") & 0xffffff);
    // Hairlines only where rows are separated, one rect for all of them.
    expect(flags(sc.rectStart[1]! + 3)).toBe(RECT_ROWS);
    expect(flags(sc.rectStart[0]! + 3)).toBe(0); // one column: no hairline rect
  });

  it("puts one shadow per slot in its own layer", () => {
    const sc = buildScene(small, new Uint32Array([0, 1, 2]), measureTables(small, atlas), atlas, light);
    expect(sc.shadows.count).toBe(3);
    for (let s = 0; s < 3; s++) expect(sc.shadows.u32[s * RECT_WORDS + 9]).toBe(RECT_SHADOW);
    expect(sc.shadows.u32[7]).toBe(0); // slot of the first shadow
    expect(sc.shadows.u32[4]! >>> 24).toBe(Math.round(light.shadow * 255));
  });

  it("uses dark text on light headers and white on dark ones", () => {
    expect(headerTextColor(rgba("#ffffff"))).toBe(rgba("#1a1a1a", 0.92));
    expect(headerTextColor(rgba("#3e63dd"))).toBe(rgba("#ffffff"));
    expect(headerTextColor(rgba(light.header.postgres))).toBe(rgba("#ffffff")); // the neutral default
  });

  it("lightens nullable names and marks columns with a note", () => {
    const s = schemaOf([table("t", [{ ...col("a"), not_null: true }, col("b")])]);
    const sc = buildScene(s, new Uint32Array([0]), measureTables(s, atlas), atlas, light);
    const colors = new Set<number>();
    for (let g = 0; g < sc.glyphs.count; g++) colors.add(sc.glyphs.u32[g * GLYPH_WORDS + 5]!);
    expect(colors.has(rgba(light.text))).toBe(true);
    expect(colors.has(rgba(light.text, 0.78))).toBe(true);
  });
});

describe("far level of detail", () => {
  it("tints the card body with the header color and leaves the header strips untinted", () => {
    const sizes = measureTables(small, atlas);
    const sc = buildScene(small, new Uint32Array([0, 1, 2]), sizes, atlas, light);
    expect(RECT_WORDS).toBe(10);
    const tint = (r: number) => sc.rects.u32[r * RECT_WORDS + 8]!;
    const head = rgba(light.header.postgres);
    expect(tint(0) & 0xffffff).toBe(head & 0xffffff);
    expect(tint(0) >>> 24).toBe(Math.round(FAR_TINT * 255));
    expect(tint(1)).toBe(0);
    expect(tint(2)).toBe(0);
    expect(tint(sc.rectStart[1]! - 1)).toBe(0); // the outline
    // Table 2 is a view: its own header color.
    expect(tint(sc.rectStart[2]!) & 0xffffff).toBe(rgba(light.header.view) & 0xffffff);
  });

  it("emits one centered far title per table that fits 90% of the card", () => {
    const long = schemaOf([table("t", [col("id")]), table("t".repeat(100), [])]);
    const sz = measureTables(long, atlas);
    const sc = buildScene(long, new Uint32Array([0, 1]), sz, atlas, light);
    expect(sc.labelStart.length).toBe(3);
    for (let s = 0; s < 2; s++) {
      const w = sc.sizes[s * 2]!;
      const h = sc.sizes[s * 2 + 1]!;
      const [a, e] = [sc.labelStart[s]!, sc.labelStart[s + 1]!];
      expect(e).toBeGreaterThan(a);
      let left = Infinity;
      let right = -Infinity;
      for (let g = a; g < e; g++) {
        const i = g * LABEL_WORDS;
        const l = sc.labels.f32;
        expect(l[i]).toBe(w / 2);
        expect(l[i + 1]).toBe(h / 2);
        expect(l[i + 9]).toBe(11);
        expect(l[i + 11]).toBe(0);
        expect(l[i + 12]).toBeCloseTo(FAR_ZOOM, 6);
        expect(sc.labels.u32[i + 8]).toBe(s);
        left = Math.min(left, l[i + 2]!);
        right = Math.max(right, l[i + 2]! + (SDF_SIZE / 2) * l[i + 4]!);
      }
      // Symmetric around the anchor, and enlarged by maxK it stays within 90% of the card.
      expect(left + right).toBeCloseTo(0, 4);
      const maxK = sc.labels.f32[a * LABEL_WORDS + 10]!;
      expect(maxK).toBeGreaterThanOrEqual(1);
      expect((right - left) * maxK).toBeLessThanOrEqual(w * 0.9 + 1e-4);
    }
    // The short title can grow far beyond 1x; the truncated one cannot.
    expect(sc.labels.f32[10]).toBeGreaterThan(5);
  });
});

describe("highlights", () => {
  const sizes = measureTables(small, atlas);
  const all = new Uint32Array([0, 1, 2]);
  const plain = buildScene(small, all, sizes, atlas, light);
  const marks: Highlights = new Map([
    ["a", { mark: "modified", columns: new Map([["name", "changed" as const]]), removedColumns: [] }],
    ["b", { mark: "added", columns: new Map(), removedColumns: [] }],
    ["c", { mark: "removed", columns: new Map(), removedColumns: [] }],
  ]);
  const marked = buildScene(small, all, sizes, atlas, light, marks);
  const u32 = (sc: typeof plain, r: number, w: number) => sc.rects.u32[r * RECT_WORDS + w]!;
  /** The outline rect of slot `s` (the last one): it carries the border color. */
  const outline = (sc: typeof plain, s: number) => sc.rectStart[s + 1]! - 1;

  it("changes nothing without highlights", () => {
    const same = buildScene(small, all, sizes, atlas, light, new Map());
    expect(Array.from(same.rects.u32.subarray(0, same.rects.count * RECT_WORDS))).toEqual(Array.from(plain.rects.u32.subarray(0, plain.rects.count * RECT_WORDS)));
    expect(same.glyphs.count).toBe(plain.glyphs.count);
  });

  it("outlines and tints marked cards and tints them at far zoom with the mark color", () => {
    // Slot 0 is "a": modified; its first rect is the card body, its last the outline.
    expect(u32(marked, outline(marked, 0), 5)).toBe(rgba(light.diff.modified));
    expect(u32(marked, 0, 4)).not.toBe(rgba(light.card));
    expect(u32(marked, 0, 8) & 0xffffff).toBe(rgba(light.diff.modified) & 0xffffff);
    expect(u32(marked, 0, 8) >>> 24).toBe(Math.round(MARK_TINT * 255));
    const bStart = marked.rectStart[1]!;
    expect(u32(marked, bStart, 4)).not.toBe(rgba(light.card));
    expect(u32(marked, outline(marked, 1), 5)).toBe(rgba(light.diff.added));
    expect(u32(marked, outline(marked, 2), 5)).toBe(rgba(light.diff.removed));
  });

  it("adds a band and an edge for a changed column and a tag glyph per marked header", () => {
    expect(marked.rectStart[1]! - marked.rectStart[0]!).toBe(5 + 2);
    expect(marked.rectStart[2]! - marked.rectStart[1]!).toBe(4);
    const band = marked.rectStart[0]! + 4; // after body, header x2, hairlines
    expect(u32(marked, band, 4) & 0xffffff).toBe(rgba(light.diff.modified) & 0xffffff);
    expect(marked.rects.f32[band * RECT_WORDS + 1]).toBe(HEADER + ROW); // the second row, "name"
    expect(marked.glyphs.count - plain.glyphs.count).toBe("changed".length + "new".length + "removed".length);
  });

  it("dims the rows of a removed table and keeps slot ranges consistent", () => {
    for (let s = 0; s < 3; s++) expect(marked.rectStart[s + 1]!).toBeGreaterThanOrEqual(marked.rectStart[s]!);
    expect(marked.rectStart[3]).toBe(marked.rects.count);
    const muted = rgba(light.muted);
    const start = marked.glyphStart[2]!;
    const colors = new Set<number>();
    for (let g = start; g < marked.glyphStart[3]!; g++) colors.add(marked.glyphs.u32[g * GLYPH_WORDS + 5]!);
    expect(colors.size).toBeGreaterThan(0);
    expect(colors.has(muted)).toBe(true);
    expect(colors.has(rgba(light.text))).toBe(false);
  });

  it("uses the dark theme colors", () => {
    const sc = buildScene(small, all, sizes, atlas, dark, marks);
    expect(u32(sc, outline(sc, 0), 5)).toBe(rgba(dark.diff.modified));
  });
});

describe("buildGroups", () => {
  it("wraps member tables with padding and a title strip", () => {
    const s = schemaOf(small.tables, [
      { name: "G", color: null, note: null, tables: [0, 1, 9] }, // 9 is not placed
      { name: "empty", color: null, note: null, tables: [2] }, // not in the scene
    ]);
    const sizes = measureTables(s, atlas);
    const sc = buildScene(s, new Uint32Array([0, 1]), sizes, atlas, light);
    const positions = new Float32Array([100, 200, 400, 50]);
    const g = buildGroups(s, sc, positions, atlas, light);
    expect(g.rects.count).toBe(1);
    const f = g.rects.f32;
    const x1 = Math.max(100 + sc.sizes[0]!, 400 + sc.sizes[2]!);
    const y1 = Math.max(200 + sc.sizes[1]!, 50 + sc.sizes[3]!);
    expect(f[0]).toBe(100 - GROUP_PADDING);
    expect(f[1]).toBe(50 - GROUP_PADDING - GROUP_TITLE);
    expect(f[2]).toBe(x1 + GROUP_PADDING - (100 - GROUP_PADDING));
    expect(f[3]).toBe(y1 + GROUP_PADDING - (50 - GROUP_PADDING - GROUP_TITLE));
    expect(g.labels.count).toBe(1); // title "G"
    // Anchored at the box top-left plus padding, always visible, large enlargement allowed.
    const l = g.labels;
    expect(l.f32[0]).toBe(f[0]! + 14);
    expect(l.f32[1]).toBe(f[1]! + 10);
    expect(l.u32[8]).toBe(NO_SLOT);
    expect(l.f32[9]).toBe(13);
    expect(l.f32[10]).toBeGreaterThan(1);
    expect(l.f32[10]).toBeLessThanOrEqual(40);
    expect(l.f32[11]).toBe(0);
    expect(l.f32[12]).toBe(Infinity);
  });
});

const end = (table: number, columns: number[] = [], cardinality: Endpoint["cardinality"] = "one"): Endpoint => ({
  table,
  columns,
  cardinality,
});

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

describe("buildLines", () => {
  const withRefs = (refs: Ref[], order = [0, 1, 2]) => {
    const s = { ...small, refs };
    const sc = buildScene(s, new Uint32Array(order), measureTables(s, atlas), atlas, light);
    return buildLines(s, sc, light);
  };

  it("skips refs with a table outside the scene", () => {
    const l = withRefs([ref(end(0, [0]), end(1)), ref(end(0, [0]), end(2))], [0, 1]);
    expect(l.count).toBe(1);
  });

  it("maps schema tables to slots and picks column or header rows", () => {
    const l = withRefs([ref(end(0, [1], "many"), end(1))], [1, 0]); // table 0 is slot 1, table 1 is slot 0
    expect(l.u32[0]).toBe(1);
    expect(l.f32[1]).toBe(HEADER + ROW + ROW / 2);
    expect(l.u32[2]).toBe(0);
    expect(l.f32[3]).toBe(HEADER / 2);
    expect(l.u32[5]! & LINE_FROM_MANY).toBeTruthy();
    expect(l.u32[5]! & LINE_TO_ONE).toBeTruthy();
    expect(l.u32[5]! & LINE_DASHED).toBe(0);
    expect(l.u32[4]).toBe(rgba(light.line.reference));
    expect(l.bytes.length).toBe(LINE_WORDS * 4);
  });

  it("dashes embedding and lineage, colors cross-database, honors overrides", () => {
    const l = withRefs([
      ref(end(0), end(1), { kind: "embedding" }),
      ref(end(0), end(1), { kind: "lineage" }),
      ref(end(0), end(1), { cross_database: true }),
      ref(end(0), end(1), { cross_database: true, color: "#123456" }),
    ]);
    const at = (i: number) => [l.u32[i * LINE_WORDS + 4]!, l.u32[i * LINE_WORDS + 5]!] as const;
    expect(at(0)).toEqual([rgba(light.line.embedding), LINE_DASHED | 4 | 16]);
    expect(at(1)[0]).toBe(rgba(light.line.lineage));
    expect(at(1)[1]! & LINE_DASHED).toBe(LINE_DASHED);
    expect(at(2)).toEqual([rgba(light.line.crossDatabase), 4 | 16]);
    expect(at(3)[0]).toBe(rgba("#123456"));
  });
});

describe("rgba", () => {
  it("packs r in the low byte and alpha in the high byte", () => {
    expect(rgba("#ff8000")).toBe(0xff0080ff);
    expect(rgba("#0a141e")).toBe(0xff1e140a);
  });

  it("expands short forms", () => {
    expect(rgba("#f80")).toBe(rgba("#ff8800"));
    expect(rgba("#f80c")).toBe(rgba("#ff8800cc"));
  });

  it("reads alpha from #rrggbbaa and applies the multiplier", () => {
    expect(rgba("#ff880080") >>> 24).toBe(0x80);
    expect(rgba("#ff8800") >>> 24).toBe(255);
    expect(rgba("#ff8800", 0.5) >>> 24).toBe(Math.round(127.5));
    expect(rgba("#ff880080", 0.5) >>> 24).toBe(64);
  });

  it("falls back to gray for invalid or missing input", () => {
    expect(rgba(undefined)).toBe(rgba("#888888"));
    expect(rgba("nonsense")).toBe(rgba("#888888"));
    expect(rgba("#zzz", 0.5)).toBe(rgba("#888888", 0.5));
  });
});

describe("timing", () => {
  it.skip("builds a 3,600-table schema (manual: remove .skip)", () => {
    const tables = Array.from({ length: 3600 }, (_, i) =>
      table(
        `table_${i}`,
        Array.from({ length: 20 }, (_, j) => col(`column_name_${j}`, j % 3 ? "varchar(255)" : "bigint", j === 0)),
      ),
    );
    const s = schemaOf(tables);
    const order = Uint32Array.from(tables, (_, i) => i);
    const t0 = performance.now();
    const sizes = measureTables(s, atlas);
    const t1 = performance.now();
    const sc = buildScene(s, order, sizes, atlas, light);
    const t2 = performance.now();
    console.log(`measure ${(t1 - t0).toFixed(1)} ms, build ${(t2 - t1).toFixed(1)} ms, glyphs ${sc.glyphs.count}`);
  });
});
