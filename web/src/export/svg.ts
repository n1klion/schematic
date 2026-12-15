// A real vector SVG of the diagram, built from the same model and the same geometry constants as the canvas
// (render/scene.ts, render/lineGeometry.ts, render/badges.ts): cards with headers, rows and icons, group boxes, bezier
// lines with crow's-foot markers, dashed embeds. Text is `<text>` (fonts as on the canvas, with fallbacks), repeated
// looks are CSS classes, icons and markers are `<symbol>`/`<path>` definitions placed with `<use>`.

import { ICON_BRACES, ICON_BUBBLE, ICON_DOT, ICON_KEY, ICON_LAYERS, ICON_LINK, FONT_FAMILY, MONO_FAMILY, type Weight } from "../render/glyphs";
import { BADGE_H, badgeText, placeBadges } from "../render/badges";
import {
  BASE,
  BUBBLE_PX,
  COLUMN_BAND,
  DOT_PX,
  EMBED_DASH,
  EMBED_ICON_PX,
  GROUP_FILL,
  ACCENT_H,
  GROUP_RADIUS,
  GROUP_STROKE,
  GROUP_TITLE_PX,
  GROUP_TITLE_X,
  HEADER,
  ICON_COL,
  ICON_PX,
  KIND_LABEL,
  KIND_PX,
  MARK_TEXT,
  NOTE_W,
  PAD,
  RADIUS,
  ROW,
  ROW_PX,
  SHADOW_DY,
  SHADOW_SIGMA,
  TITLE_PX,
  TYPE_PX,
  cardStyle,
  columnIcon,
  embedParents,
  fitText,
  groupBoxes,
  localName,
  mixColor,
} from "../render/scene";
import { measureText } from "../render/glyphs";
import { MANY_LEN, MANY_SPREAD, ONE_SPREAD, ONE_X } from "../render/lineGeometry";
import { type Theme, rgba } from "../render/theme";
import { exportBounds } from "./bounds";
import { EXPORT_PADDING, SHADOW_MAX_TABLES } from "./options";
import { type DiagramSnapshot, lineGeometry, slotSizes } from "./snapshot";

export interface SvgOptions {
  theme: Theme;
  /** No background rectangle. */
  transparent: boolean;
  /** Comment badges. */
  badges: boolean;
  padding?: number;
  /** Becomes the `<title>` of the image. */
  title?: string;
}

/** Dash and gap of non-reference lines, world units (the canvas' 6 / 4). */
const LINE_DASH = "6 4";
const LINE_WIDTH = 1.5;
/** Crow's foot: two strokes fan from the card edge into the line (the stub is the third); a bar marks "one". */
const MANY_PATH = `M0-${MANY_SPREAD}L${MANY_LEN} 0L0 ${MANY_SPREAD}`;
const ONE_PATH = `M${ONE_X}-${ONE_SPREAD}V${ONE_SPREAD}`;
/** Share of a header's top half that is lighter (see `buildScene`). */

/** Fonts with the fallbacks of other platforms (the canvas draws with the first available of the system stack). */
const SANS = FONT_FAMILY.replace(/sans-serif$/, '"Helvetica Neue", Arial, sans-serif');
const MONO = MONO_FAMILY;

const ICONS: Record<number, { id: string; body: string }> = {
  [ICON_KEY]: {
    id: "i-key",
    body:
      '<path fill-rule="evenodd" stroke="none" d="M9 9a7 7 0 1 0 14 0a7 7 0 1 0-14 0zM13.2 9a2.8 2.8 0 1 0 5.6 0a2.8 2.8 0 1 0-5.6 0z"/>' +
      '<path stroke="none" d="M14.2 14h3.6v17h-3.6zM17.5 21.5h5v3.4h-5zM17.5 27h4v3.4h-4z"/>',
  },
  [ICON_LINK]: {
    id: "i-link",
    body:
      '<g fill="none" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" transform="translate(16 16) rotate(-45)">' +
      '<rect x="-14" y="-5.5" width="16" height="11" rx="5.5"/><rect x="-2" y="-5.5" width="16" height="11" rx="5.5"/></g>',
  },
  [ICON_BRACES]: {
    id: "i-braces",
    body:
      '<path fill="none" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" d="' +
      "M14 3.5Q9.5 3.5 9.5 8V12.5Q9.5 16 5 16Q9.5 16 9.5 19.5V24Q9.5 28.5 14 28.5" +
      "M18 3.5Q22.5 3.5 22.5 8V12.5Q22.5 16 27 16Q22.5 16 22.5 19.5V24Q22.5 28.5 18 28.5" +
      '"/>',
  },
  [ICON_LAYERS]: {
    id: "i-layers",
    body:
      '<path stroke="none" d="M16 3L29.5 10L16 17L2.5 10z"/>' +
      '<path fill="none" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" d="M3.5 15.5L16 22L28.5 15.5M3.5 21.5L16 28L28.5 21.5"/>',
  },
  [ICON_BUBBLE]: {
    id: "i-note",
    body:
      '<path fill-rule="evenodd" stroke="none" d="M7 3.5H25A5 5 0 0 1 30 8.5V18.5A5 5 0 0 1 25 23.5H7A5 5 0 0 1 2 18.5V8.5A5 5 0 0 1 7 3.5zM7 9H25V11.6H7zM7 15H18V17.6H7z"/>' +
      '<path stroke="none" d="M8 22L7 30L16 23z"/>',
  },
  [ICON_DOT]: { id: "i-dot", body: '<circle cx="16" cy="16" r="8" stroke="none"/>' },
};

/** XML-safe text. */
export function esc(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "").replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
}

/** A number for an attribute: at most 2 decimals, no trailing zeros. */
export function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

const hex2 = (n: number) => (n & 255).toString(16).padStart(2, "0");
/** `#rrggbb` of a packed color (see `rgba`). */
export const hexOf = (c: number) => `#${hex2(c)}${hex2(c >>> 8)}${hex2(c >>> 16)}`;
/** Alpha of a packed color, 0..1. */
export const alphaOf = (c: number) => (c >>> 24) / 255;

/** `prop:#rrggbb` plus `prop-opacity` when the color is not opaque. */
function paint(prop: "fill" | "stroke", c: number): string {
  const a = alphaOf(c);
  return `${prop}:${hexOf(c)}${a < 1 ? `;${prop}-opacity:${num(a)}` : ""}`;
}

/** CSS classes: equal declarations share one short class name. */
class Styles {
  private names = new Map<string, string>();

  cls(decl: string): string {
    let n = this.names.get(decl);
    if (!n) {
      n = `s${this.names.size.toString(36)}`;
      this.names.set(decl, n);
    }
    return n;
  }

  css(): string {
    return [...this.names].map(([decl, n]) => `.${n}{${decl}}`).join("\n");
  }
}

const FAMILY: Record<Weight, string> = { 0: SANS, 1: SANS, 2: MONO };

/**
 * The SVG of a snapshot, or null when it has no tables. All geometry is in world units (one unit is one CSS pixel at
 * 100%); the image's width and height are those of the content plus the margin.
 */
export function buildSvg(s: DiagramSnapshot, o: SvgOptions): string | null {
  const bounds = exportBounds(s, { badges: o.badges }, o.padding ?? EXPORT_PADDING);
  if (!bounds) return null;
  const { schema, atlas, theme } = { schema: s.schema, atlas: s.atlas, theme: o.theme };
  const st = new Styles();
  const usedIcons = new Set<number>();
  const sizes = slotSizes(s);
  const parent = embedParents(schema);
  const white = rgba("#ffffff");

  const text = (str: string, x: number, y: number, px: number, weight: Weight, color: number, anchor: "start" | "end" | "middle" = "start") => {
    const decl = `font-family:${FAMILY[weight]};font-size:${px}px${weight === 1 ? ";font-weight:600" : ""};${paint("fill", color)}${anchor === "start" ? "" : `;text-anchor:${anchor}`}`;
    return `<text class="${st.cls(decl)}" x="${num(x)}" y="${num(y)}">${esc(str)}</text>`;
  };
  const icon = (cp: number, x: number, y: number, px: number, color: number) => {
    usedIcons.add(cp);
    const a = alphaOf(color);
    const decl = `fill:${hexOf(color)};stroke:${hexOf(color)}${a < 1 ? `;opacity:${num(a)}` : ""}`;
    return `<use xlink:href="#${ICONS[cp]!.id}" class="${st.cls(decl)}" x="${num(x)}" y="${num(y)}" width="${num(px)}" height="${num(px)}"/>`;
  };
  const rect = (x: number, y: number, w: number, h: number, fill: number, r = 0) =>
    `<rect class="${st.cls(paint("fill", fill))}" x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}"${r ? ` rx="${num(r)}"` : ""}/>`;

  // ---- group boxes
  const groups: string[] = [];
  for (const g of groupBoxes(schema, s.tables, s.positions, sizes)) {
    const color = g.color ?? theme.group;
    const w = g.x1 - g.x0;
    const decl = `${paint("fill", rgba(color, GROUP_FILL))};${paint("stroke", rgba(color, GROUP_STROKE))};stroke-width:1`;
    groups.push(`<rect class="${st.cls(decl)}" x="${num(g.x0 + 0.5)}" y="${num(g.y0 + 0.5)}" width="${num(w - 1)}" height="${num(g.y1 - g.y0 - 1)}" rx="${GROUP_RADIUS - 0.5}"/>`);
    const title = fitText(atlas, g.name, Math.max(1, w - 28), GROUP_TITLE_PX, 1).text;
    groups.push(text(title, g.x0 + GROUP_TITLE_X, g.y0 + 10 + 14, GROUP_TITLE_PX, 1, rgba(color)));
  }

  // ---- lines
  const lines: string[] = [];
  for (const l of lineGeometry(s)) {
    const r = schema.refs[l.ref]!;
    const color = rgba(r.color ?? (r.cross_database ? theme.line.crossDatabase : theme.line[r.kind]));
    const solid = st.cls(paint("stroke", color));
    const dashed = r.kind !== "reference";
    const c = l.cp;
    lines.push(`<path class="${dashed ? st.cls(`${paint("stroke", color)};stroke-dasharray:${LINE_DASH}`) : solid}" d="M${num(l.from[0])} ${num(l.from[1])}L${num(c[0]!)} ${num(c[1]!)}C${num(c[2]!)} ${num(c[3]!)} ${num(c[4]!)} ${num(c[5]!)} ${num(c[6]!)} ${num(c[7]!)}L${num(l.to[0])} ${num(l.to[1])}"/>`);
    const marker = (card: { cardinality: string }, x: number, y: number, side: number) => {
      if (card.cardinality !== "many" && card.cardinality !== "one") return;
      const at = side > 0 ? `x="${num(x)}" y="${num(y)}"` : `transform="translate(${num(x)} ${num(y)}) scale(-1 1)"`;
      lines.push(`<use xlink:href="#${card.cardinality === "many" ? "m-many" : "m-one"}" class="${solid}" ${at}/>`);
    };
    marker(r.from, l.from[0], l.from[1], l.fromSide);
    marker(r.to, l.to[0], l.to[1], l.toSide);
  }

  // ---- cards
  const shadows: string[] = [];
  const cards: string[] = [];
  const badgesBySlot = new Map<number, ReturnType<typeof placeBadges>>();
  if (o.badges) for (const b of placeBadges(s.badges, sizes, atlas)) badgesBySlot.set(b.slot, [...(badgesBySlot.get(b.slot) ?? []), b]);
  const shadowRects = s.tables.length <= SHADOW_MAX_TABLES;
  const kindColor = rgba(theme.muted);
  const typeColor = rgba(theme.muted);
  const embeddedColor = rgba(theme.embedded);
  const dotColor = rgba(theme.selection, 0.7);
  const pkColor = rgba(theme.pk);
  const fkColor = rgba(theme.fk);
  const divider = st.cls(`fill:none;${paint("stroke", rgba(theme.divider))};stroke-width:1`);

  for (let slot = 0; slot < s.tables.length; slot++) {
    const ti = s.tables[slot]!;
    const t = schema.tables[ti]!;
    const embed = t.kind === "embed";
    const x = s.positions[slot * 2]!;
    const y = s.positions[slot * 2 + 1]!;
    const w = sizes[slot * 2]!;
    const h = sizes[slot * 2 + 1]!;
    const mark = s.highlights?.get(t.id);
    const style = cardStyle(schema, ti, parent, theme, mark);
    const mid = HEADER / 2;
    const out: string[] = [`<g transform="translate(${num(x)} ${num(y)})">`];
    if (shadowRects) shadows.push(`<rect x="${num(x)}" y="${num(y + SHADOW_DY)}" width="${num(w)}" height="${num(h)}" rx="${RADIUS}"/>`);

    out.push(rect(0, 0, w, h, style.fill, RADIUS));
    // Header: one rounded-top shape, a hairline under it and (non-embeds) the accent strip clipped by the corners.
    out.push(
      `<path class="${st.cls(paint("fill", style.head))}" d="M0 ${HEADER}V${RADIUS}a${RADIUS} ${RADIUS} 0 0 1 ${RADIUS}-${RADIUS}h${num(w - 2 * RADIUS)}a${RADIUS} ${RADIUS} 0 0 1 ${RADIUS} ${RADIUS}V${HEADER}z"/>`,
    );
    if (style.accent !== null) {
      const ax = RADIUS - Math.sqrt(RADIUS * RADIUS - (RADIUS - ACCENT_H) ** 2);
      out.push(
        `<path class="${st.cls(paint("fill", style.accent))}" d="M${num(ax)} ${ACCENT_H}A${RADIUS} ${RADIUS} 0 0 1 ${RADIUS} 0h${num(w - 2 * RADIUS)}A${RADIUS} ${RADIUS} 0 0 1 ${num(w - ax)} ${ACCENT_H}z"/>`,
      );
    }
    out.push(`<path class="${st.cls(`fill:none;${paint("stroke", rgba(theme.border))};stroke-width:1`)}" d="M0 ${HEADER - 0.5}H${num(w)}"/>`);
    if (t.columns.length > 1) {
      let d = "";
      for (let i = 1; i < t.columns.length; i++) d += `M${PAD} ${HEADER + i * ROW}H${num(w - PAD)}`;
      out.push(`<path class="${divider}" d="${d}"/>`);
    }

    // Title line.
    let titleX = PAD;
    if (embed) {
      out.push(icon(ICON_BRACES, PAD, mid - EMBED_ICON_PX / 2, EMBED_ICON_PX, theme.dark ? mixColor(style.base, white, 0.4) : style.base));
      titleX += ICON_COL;
    }
    let right = w - PAD;
    if (t.note) {
      out.push(icon(ICON_BUBBLE, w - PAD - 5 - BUBBLE_PX / 2, mid - BUBBLE_PX / 2, BUBBLE_PX, typeColor));
      right -= NOTE_W;
    }
    let titleMax = right - titleX;
    const kind = KIND_LABEL[t.kind];
    if (kind) {
      const kw = measureText(atlas, kind, KIND_PX, 0);
      out.push(text(kind, right, mid + BASE.kind, KIND_PX, 0, kindColor, "end"));
      right -= kw + PAD;
      titleMax -= kw + PAD;
    }
    if (mark) {
      const tag = MARK_TEXT[mark.mark]!;
      out.push(text(tag, right, mid + BASE.kind, KIND_PX, 1, rgba(theme.diff[mark.mark]), "end"));
      titleMax -= measureText(atlas, tag, KIND_PX, 1) + PAD;
    }
    out.push(text(fitText(atlas, localName(t), titleMax, TITLE_PX, 1).text, titleX, mid + BASE.title, TITLE_PX, 1, style.titleColor));

    // Rows.
    if (t.columns.length === 0) out.push(text("no fields", PAD + ICON_COL, HEADER + ROW / 2 + 4, ROW_PX, 0, typeColor));
    t.columns.forEach((c, i) => {
      const rtop = HEADER + i * ROW;
      const rmid = rtop + ROW / 2;
      const cm = mark?.columns.get(c.name);
      if (cm) {
        const cc = cm === "added" ? theme.diff.added : theme.diff.modified;
        out.push(rect(1, rtop, w - 2, ROW, rgba(cc, COLUMN_BAND)), rect(1, rtop, 3, ROW, rgba(cc)));
      }
      const ic = columnIcon(c);
      if (ic !== null) out.push(icon(ic, PAD, rmid - ICON_PX / 2, ICON_PX, c.pk ? pkColor : c.fk ? fkColor : embeddedColor));
      const typeMax = (w - 2 * PAD - ICON_COL) * 0.55;
      const ty = fitText(atlas, c.ty.text, typeMax, TYPE_PX, 2);
      out.push(text(ty.text, w - PAD, rmid + BASE.type, TYPE_PX, 2, c.embed !== null ? embeddedColor : typeColor, "end"));
      const weight: Weight = c.pk ? 1 : 0;
      const nameX = PAD + ICON_COL;
      const name = fitText(atlas, c.name, Math.max(0, w - PAD - ty.width - nameX - 10 - (c.note ? 8 : 0)), ROW_PX, weight);
      out.push(text(name.text, nameX, rmid + BASE.name, ROW_PX, weight, c.not_null || c.pk ? style.rowName : style.rowNullable));
      if (c.note) out.push(icon(ICON_DOT, nameX + name.width + 4 + 1.5 - DOT_PX / 2, rmid - DOT_PX / 2, DOT_PX, dotColor));
    });

    // Outline: inside the card's edge, dashed for embeds.
    const stroke = `fill:none;${paint("stroke", style.stroke)};stroke-width:1${embed ? `;stroke-dasharray:${EMBED_DASH[0]} ${EMBED_DASH[1]}` : ""}`;
    out.push(`<rect class="${st.cls(stroke)}" x=".5" y=".5" width="${num(w - 1)}" height="${num(h - 1)}" rx="${RADIUS - 0.5}"/>`);

    for (const b of badgesBySlot.get(slot) ?? []) {
      const { x: bx, y: by, w: bw, h: bh } = b.rect;
      out.push(rect(bx, by, bw, bh, rgba(theme.comment), bh / 2));
      out.push(text(badgeText(b.count), bx + bw / 2, by + BADGE_H / 2 + 3.5, 10, 1, white, "middle"));
    }
    out.push("</g>");
    cards.push(out.join(""));
  }

  // ---- assemble (the style sheet last: every class is interned by now)
  const body: string[] = [];
  if (!o.transparent) body.push(`<rect class="${st.cls(`fill:${hexOf(rgba(theme.background))}`)}" x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}"/>`);
  if (groups.length > 0) body.push(`<g>${groups.join("")}</g>`);
  if (lines.length > 0) body.push(`<g fill="none" stroke-width="${LINE_WIDTH}">${lines.join("")}</g>`);
  if (shadows.length > 0) body.push(`<g filter="url(#shadow)" class="${st.cls(`fill:#000;fill-opacity:${num(theme.shadow)}`)}">${shadows.join("")}</g>`);
  body.push(`<g>${cards.join("")}</g>`);
  const defs: string[] = [`<style>\n${st.css()}\n</style>`];
  for (const cp of [...usedIcons].sort((a, b) => a - b)) defs.push(`<symbol id="${ICONS[cp]!.id}" viewBox="0 0 32 32">${ICONS[cp]!.body}</symbol>`);
  if (lines.some((l) => l.includes("#m-many"))) defs.push(`<path id="m-many" d="${MANY_PATH}"/>`);
  if (lines.some((l) => l.includes("#m-one"))) defs.push(`<path id="m-one" d="${ONE_PATH}"/>`);
  if (shadows.length > 0) {
    defs.push(`<filter id="shadow" filterUnits="userSpaceOnUse" x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}"><feGaussianBlur stdDeviation="${SHADOW_SIGMA}"/></filter>`);
  }
  const head = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${bounds.w}" height="${bounds.h}" viewBox="${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}">`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${head}\n${o.title ? `<title>${esc(o.title)}</title>\n` : ""}<defs>\n${defs.join("\n")}\n</defs>\n${body.join("\n")}\n</svg>\n`;
}
