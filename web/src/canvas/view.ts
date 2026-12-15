// The diagram view: owns the renderer and the camera, turns pointer and keyboard input into pan, zoom, selection
// and table drags.

import type { Count, ThreadAnchor } from "../api/comments";
import { resolveMarkers } from "../comments/markers";
import type { Schema } from "../model";
import { type BadgeSource, type PlacedBadge, buildBadges, hitBadge, placeBadges, rowAt } from "../render/badges";
import { GlyphAtlas } from "../render/glyphs";
import { type Camera, Renderer } from "../render/renderer";
import { distanceToCurve, lineControlPoints, lineScale } from "../render/lineGeometry";
import { Builder, type Instances, LINE_WORDS, NO_SLOT, type Scene, buildGroups, buildLines, buildRowBands, buildScene } from "../render/scene";
import type { Highlights } from "../render/highlights";
import type { DiagramSnapshot } from "../export/snapshot";
import { type Theme, light, rgba } from "../render/theme";
import { ARRANGE_MS, fitCamera, interpolate, lerpCamera, progress } from "./animate";
import { relatedSlots } from "./focus";
import { Grid } from "./grid";
import { History, type Move } from "./history";

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 4;
/** Pointer travel in CSS px before a press becomes a drag. */
const DRAG_THRESHOLD = 3;
/** Arrow presses closer than this merge into one undo entry. */
const MERGE_MS = 500;
const KEY_ZOOM = 1.25;
/** Pointer distance in CSS px within which a press selects a relationship line. */
const LINE_HIT_PX = 6;
/** `focus` keeps the current zoom when it is at least this, else zooms to 1. */
const READABLE_ZOOM = 0.6;

export interface FrameStats {
  /** CPU time of the last `render` call, ms. */
  cpu: number;
}

type Drag =
  | { kind: "pan"; x: number; y: number }
  | {
      kind: "move";
      slot: number;
      /** Client coordinates of the press. */
      x: number;
      y: number;
      slots: number[];
      from: Float32Array;
      started: boolean;
      /** The press was on an already selected table without a modifier: a click collapses the selection to it. */
      collapse: boolean;
    }
  | { kind: "marquee"; x: number; y: number; wx: number; wy: number; base: Set<number>; started: boolean };

/** A table row hit: the slot, the schema table index and the column index (null: the header). */
export interface RowHit {
  slot: number;
  table: number;
  column: number | null;
}

export class View {
  readonly atlas = new GlyphAtlas();
  readonly renderer: Renderer;
  readonly history = new History();
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  schema: Schema | null = null;
  scene: Scene | null = null;
  positions = new Float32Array(0);
  selected = new Set<number>();
  stats: FrameStats = { cpu: 0 };
  /** Called after tables were moved (drag end, arrows, undo, redo); `positions` already holds the result. */
  onMoved: ((move: Move) => void) | null = null;
  /** Called when the selection changes, with the selected slots in ascending order. */
  onSelectionChange: ((slots: number[]) => void) | null = null;
  /** Schema index of the selected relationship (a line clicked on the canvas), if any. Exclusive with a table selection. */
  selectedRef: number | null = null;
  /** Called when the selected relationship changes. */
  onRefChange: ((ref: number | null) => void) | null = null;
  /** Called when a comment badge is clicked. */
  onBadgeClick: ((anchor: ThreadAnchor) => void) | null = null;
  /** Called on a right click over a table (`column`: the row, null: the header). Return true to suppress the browser's menu. */
  onContextMenu: ((hit: RowHit, clientX: number, clientY: number) => boolean) | null = null;
  /** Tables marked by the visual diff of a proposal (by table id); read whenever the scene is built. */
  highlights: Highlights | null = null;
  private comments: Count[] = [];
  private badges: PlacedBadge[] = [];
  private badgeItems: BadgeSource[] = [];
  private grid = new Grid();
  private tables: Uint32Array = new Uint32Array(0);
  private allSizes: Float64Array = new Float64Array(0);
  private lines: Instances | null = null;
  /** Schema ref index of every line instance. */
  private lineRefs: number[] = [];
  /** Slots linked to the selection by a line (focus mode: drawn undimmed, not outlined). */
  private related = new Set<number>();
  private frame = 0;
  private drag: Drag | null = null;
  private space = false;
  /** The last history entry came from arrow keys at this time (0: it did not). */
  private arrowAt = 0;
  private resizeObserver: ResizeObserver;
  /** The running arrange animation, if any. */
  private animation: { finish: () => void; cancel: () => void } | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    theme: Theme = light,
  ) {
    this.renderer = new Renderer(canvas, this.atlas, theme);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
    canvas.tabIndex = 0;
    canvas.style.outline = "none";
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("contextmenu", this.onContextMenuEvent);
    canvas.addEventListener("keydown", this.onKeyDown);
    canvas.addEventListener("keyup", this.onKeyUp);
    canvas.addEventListener("blur", this.onBlur);
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.animation?.cancel();
    this.animation = null;
    cancelAnimationFrame(this.frame);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    this.canvas.removeEventListener("contextmenu", this.onContextMenuEvent);
    this.canvas.removeEventListener("keydown", this.onKeyDown);
    this.canvas.removeEventListener("keyup", this.onKeyUp);
    this.canvas.removeEventListener("blur", this.onBlur);
  }

  /** Shows `tables` (schema indices) at `positions` (`[x, y]` per table); `sizes` are `[w, h]` per schema table. */
  show(schema: Schema, tables: Uint32Array, sizes: Float64Array, positions: Float64Array) {
    this.animation?.cancel();
    this.animation = null;
    this.schema = schema;
    this.tables = tables;
    this.allSizes = sizes;
    this.scene = buildScene(schema, tables, sizes, this.atlas, this.renderer.theme, this.highlights);
    this.positions = Float32Array.from(positions);
    const hadSelection = this.selected.size > 0;
    this.selected.clear();
    this.drag = null;
    this.arrowAt = 0;
    this.history.clear();
    this.grid.clear();
    for (let s = 0; s < tables.length; s++) {
      this.grid.update(s, this.positions[s * 2]!, this.positions[s * 2 + 1]!, this.scene.sizes[s * 2]!, this.scene.sizes[s * 2 + 1]!);
    }
    this.renderer.setScene(this.scene, this.positions);
    this.setLines();
    this.renderer.setOverlay(null);
    this.updateGroups();
    this.rebuildBadges();
    this.fit();
    if (hadSelection) this.onSelectionChange?.([]);
    this.setRef(null);
    this.related.clear();
    this.applyFocus();
  }

  /** Switches the colors; the scene is rebuilt, the camera, positions and selection stay. */
  setTheme(theme: Theme) {
    if (theme === this.renderer.theme) return;
    this.renderer.theme = theme;
    const { schema } = this;
    if (!schema || !this.scene) return this.invalidate();
    this.scene = buildScene(schema, this.tables, this.allSizes, this.atlas, theme, this.highlights);
    this.renderer.setScene(this.scene, this.positions);
    for (const s of this.selected) this.renderer.setSelected(s, true);
    this.renderer.top = [...this.selected].sort((a, b) => a - b);
    this.setLines();
    this.related.clear();
    this.applyFocus();
    this.updateGroups();
    this.rebuildBadges();
    this.invalidate();
  }

  /** The shown diagram as an export draws it (current positions, theme-independent); null before a schema is shown. */
  snapshot(): (DiagramSnapshot & { atlas: GlyphAtlas }) | null {
    if (!this.schema || this.tables.length === 0) return null;
    return {
      schema: this.schema,
      tables: this.tables,
      positions: this.positions.slice(),
      sizes: this.allSizes,
      atlas: this.atlas,
      highlights: this.highlights,
      badges: this.badgeItems,
    };
  }

  /** Sets the open-thread counts of the shown file; they become badges on the commented rows. */
  setComments(counts: Count[]) {
    this.comments = counts;
    this.rebuildBadges();
    this.invalidate();
  }

  /** The comment badge under a world point, if any (a few pixels of slack around it). */
  hitBadge(x: number, y: number): PlacedBadge | null {
    return hitBadge(this.badges, this.positions, x, y, 2 / this.camera.zoom);
  }

  /** The table row under a world point: the slot, its schema table and the column index (null: the header). */
  hitRow(x: number, y: number): RowHit | null {
    const slot = this.hit(x, y);
    if (slot === null || !this.schema) return null;
    const table = this.tables[slot]!;
    const count = this.schema.tables[table]?.columns.length ?? 0;
    return { slot, table, column: rowAt(y - this.positions[slot * 2 + 1]!, count) };
  }

  /** World coordinates of a pointer event. */
  worldOf(e: { clientX: number; clientY: number }): [number, number] {
    return this.world(e);
  }

  /** Selects a relationship (highlights its line, clears the table selection); `null` clears it. */
  selectRef(ref: number | null) {
    if (ref !== null) this.select([]);
    this.setRef(ref);
  }

  /** The schema ref index of the line near a world point, if any (the closest within `LINE_HIT_PX`). */
  hitLine(x: number, y: number): number | null {
    const lines = this.lines;
    const s = this.scene;
    if (!lines || !s) return null;
    const pos = this.positions;
    let best = -1;
    let bestD = LINE_HIT_PX / this.camera.zoom;
    const a = { x: 0, y: 0, w: 0 };
    const b = { x: 0, y: 0, w: 0 };
    const ls = lineScale(this.camera.zoom);
    for (let k = 0; k < lines.count; k++) {
      const i = k * LINE_WORDS;
      const sa = lines.u32[i]!;
      const sb = lines.u32[i + 2]!;
      a.x = pos[sa * 2]!;
      a.y = pos[sa * 2 + 1]!;
      a.w = s.sizes[sa * 2]!;
      b.x = pos[sb * 2]!;
      b.y = pos[sb * 2 + 1]!;
      b.w = s.sizes[sb * 2]!;
      const d = distanceToCurve(lineControlPoints(a, b, lines.f32[i + 1]!, lines.f32[i + 3]!, sa === sb, ls), x, y, bestD);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return best < 0 ? null : this.lineRefs[best]!;
  }

  /** Centers `slots` in the viewport, minus `reserveRight` CSS px on the right (space about to be taken by a panel).
   * Keeps the zoom when it is readable (>= 0.6), else zooms to 1; zooms out only as far as needed to fit them. */
  focus(slots: Iterable<number>, reserveRight = 0) {
    const s = this.scene;
    if (!s) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const i of slots) {
      x0 = Math.min(x0, this.positions[i * 2]!);
      y0 = Math.min(y0, this.positions[i * 2 + 1]!);
      x1 = Math.max(x1, this.positions[i * 2]! + s.sizes[i * 2]!);
      y1 = Math.max(y1, this.positions[i * 2 + 1]! + s.sizes[i * 2 + 1]!);
    }
    if (x0 === Infinity) return;
    const pad = 40;
    const width = Math.max(1, this.renderer.width - reserveRight);
    const height = this.renderer.height;
    const fits = Math.min(width / (x1 - x0 + 2 * pad), height / (y1 - y0 + 2 * pad));
    const wanted = this.camera.zoom >= READABLE_ZOOM ? this.camera.zoom : 1;
    const zoom = clamp(Math.min(wanted, fits), MIN_ZOOM, MAX_ZOOM);
    this.camera = { zoom, x: (x0 + x1) / 2 - width / zoom / 2, y: (y0 + y1) / 2 - height / zoom / 2 };
    this.invalidate();
  }

  /** Zooms to show the whole diagram. */
  fit() {
    this.fitSlots(null);
  }

  /** Zooms to show `slots` (all tables when `null`). */
  fitSlots(slots: Iterable<number> | null) {
    const camera = this.cameraFor(slots, this.positions);
    if (camera) this.camera = camera;
    this.invalidate();
  }

  /** The camera that shows `slots` (all tables when `null`) at `positions`; null when there is nothing to show. */
  private cameraFor(slots: Iterable<number> | null, positions: ArrayLike<number>): Camera | null {
    const s = this.scene;
    if (!s || s.tables.length === 0) return null;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (i: number) => {
      x0 = Math.min(x0, positions[i * 2]!);
      y0 = Math.min(y0, positions[i * 2 + 1]!);
      x1 = Math.max(x1, positions[i * 2]! + s.sizes[i * 2]!);
      y1 = Math.max(y1, positions[i * 2 + 1]! + s.sizes[i * 2 + 1]!);
    };
    if (slots) for (const i of slots) add(i);
    else for (let i = 0; i < s.tables.length; i++) add(i);
    if (x0 === Infinity) return null;
    const { width, height } = this.renderer;
    return fitCamera({ x0, y0, x1, y1 }, width, height, { minZoom: MIN_ZOOM, maxZoom: 1 });
  }

  /** The slot under a world point, topmost first. */
  hit(x: number, y: number): number | null {
    return this.grid.query(x, y, this.renderer.top);
  }

  moveTable(slot: number, x: number, y: number) {
    this.moveTables([slot], new Float32Array([x, y]));
  }

  /** Moves `slots` to `xy` (`[x, y]` per slot): updates the grid and texels, rebuilds groups and redraws once. */
  moveTables(slots: number[], xy: Float32Array) {
    const s = this.scene;
    if (!s) return;
    slots.forEach((slot, i) => {
      const x = xy[i * 2]!;
      const y = xy[i * 2 + 1]!;
      this.positions[slot * 2] = x;
      this.positions[slot * 2 + 1] = y;
      this.grid.update(slot, x, y, s.sizes[slot * 2]!, s.sizes[slot * 2 + 1]!);
      this.renderer.setPosition(slot, x, y);
    });
    if (this.schema && this.schema.groups.length > 0) this.updateGroups();
    this.invalidate();
  }

  /** Replaces the selection; selected tables are drawn on top, in their usual order. */
  select(slots: Iterable<number>) {
    const next = new Set(slots);
    let changed = next.size !== this.selected.size;
    for (const s of this.selected) {
      if (!next.has(s)) {
        this.renderer.setSelected(s, false);
        changed = true;
      }
    }
    for (const s of next) {
      if (!this.selected.has(s)) {
        this.renderer.setSelected(s, true);
        changed = true;
      }
    }
    if (!changed) return;
    this.selected = next;
    this.renderer.top = [...next].sort((a, b) => a - b);
    this.setRef(null);
    this.applyFocus();
    this.invalidate();
    this.onSelectionChange?.(this.renderer.top);
  }

  selectAll() {
    const n = this.scene?.tables.length ?? 0;
    this.select(Array.from({ length: n }, (_, i) => i));
  }

  undo() {
    this.settle();
    const m = this.history.undo();
    if (m) this.apply(m, m.from);
  }

  redo() {
    this.settle();
    const m = this.history.redo();
    if (m) this.apply(m, m.to);
  }

  /**
   * Moves `slots` to `to` (`[x, y]` per slot) as an auto-arrange: the tables glide there (`ARRANGE_MS`), then it is one
   * undo entry and `onMoved` reports it. With `fit`, the camera glides to show the whole diagram. Only the position
   * texels change per frame; the scene is not rebuilt.
   */
  arrangeTo(slots: number[], to: Float32Array, fit: boolean) {
    this.settle();
    const from = this.gather(slots);
    if (from.every((v, i) => v === to[i])) {
      if (fit) this.fit();
      return;
    }
    const move: Move = { slots, from, to, arrange: true };
    const target = fit ? this.cameraFor(null, this.afterMove(slots, to)) : null;
    this.glide(slots, from, to, target, () => {
      this.arrowAt = 0;
      this.history.push(move);
      this.onMoved?.(move);
    });
  }

  /** Finishes a running animation at once (its end state is applied and reported). */
  settle() {
    this.animation?.finish();
  }

  /** The positions of every slot once `slots` are at `xy`. */
  private afterMove(slots: number[], xy: Float32Array): Float32Array {
    const all = this.positions.slice();
    slots.forEach((slot, i) => {
      all[slot * 2] = xy[i * 2]!;
      all[slot * 2 + 1] = xy[i * 2 + 1]!;
    });
    return all;
  }

  /** Animates `slots` from `from` to `to` (and the camera to `camera`); `done` runs once they have arrived. */
  private glide(slots: number[], from: Float32Array, to: Float32Array, camera: Camera | null, done: () => void) {
    this.settle();
    const start = performance.now();
    const camera0 = this.camera;
    const frame = new Float32Array(from.length);
    const animation = {
      id: 0,
      cancel: () => cancelAnimationFrame(animation.id),
      finish: () => {
        cancelAnimationFrame(animation.id);
        this.animation = null;
        this.moveTables(slots, to);
        if (camera) this.camera = camera;
        this.invalidate();
        done();
      },
    };
    const step = () => {
      const t = (performance.now() - start) / ARRANGE_MS;
      if (t >= 1) return animation.finish();
      const e = progress(t * ARRANGE_MS);
      interpolate(from, to, e, frame);
      this.shift(slots, frame);
      if (camera) this.camera = lerpCamera(camera0, camera, e);
      this.draw();
      animation.id = requestAnimationFrame(step);
    };
    this.animation = animation;
    animation.id = requestAnimationFrame(step);
  }

  /** One animation frame: the position texels (one upload) and the group boxes; the hit grid waits for the end. */
  private shift(slots: number[], xy: Float32Array) {
    slots.forEach((slot, i) => {
      this.positions[slot * 2] = xy[i * 2]!;
      this.positions[slot * 2 + 1] = xy[i * 2 + 1]!;
    });
    this.renderer.setPositions(slots, xy);
    if (this.schema && this.schema.groups.length > 0) this.updateGroups();
  }

  /** Moves the selection by `(dx, dy)` world units as one undo entry (merged with a recent arrow move). */
  nudge(dx: number, dy: number) {
    const slots = [...this.selected].sort((a, b) => a - b);
    if (slots.length === 0) return;
    const from = this.gather(slots);
    const to = from.map((v, i) => v + (i % 2 === 0 ? dx : dy));
    this.moveTables(slots, to);
    const now = performance.now();
    const move = { slots, from, to };
    this.history.push(move, this.arrowAt > 0 && now - this.arrowAt < MERGE_MS);
    this.arrowAt = now;
    this.onMoved?.(move);
  }

  zoomAt(factor: number, sx: number, sy: number) {
    const c = this.camera;
    const zoom = clamp(c.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const wx = c.x + sx / c.zoom;
    const wy = c.y + sy / c.zoom;
    this.camera = { zoom, x: wx - sx / zoom, y: wy - sy / zoom };
    this.invalidate();
  }

  panBy(dx: number, dy: number) {
    this.camera = { ...this.camera, x: this.camera.x + dx / this.camera.zoom, y: this.camera.y + dy / this.camera.zoom };
    this.invalidate();
  }

  invalidate() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  /** Renders now; returns the CPU time spent. */
  draw(): number {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    const t0 = performance.now();
    this.renderer.render(this.camera);
    this.stats.cpu = performance.now() - t0;
    return this.stats.cpu;
  }

  private apply(m: Move, xy: Float32Array) {
    this.arrowAt = 0;
    if (m.arrange) {
      // An arrange glides back (or forth) and leaves the selection as it is.
      const from = this.gather(m.slots);
      this.glide(m.slots, from, xy, null, () => this.onMoved?.({ slots: m.slots, from, to: xy, arrange: true }));
      return;
    }
    this.moveTables(m.slots, xy);
    this.select(m.slots);
    this.onMoved?.({ slots: m.slots, from: this.gather(m.slots), to: xy });
  }

  private gather(slots: number[]): Float32Array {
    const xy = new Float32Array(slots.length * 2);
    slots.forEach((s, i) => {
      xy[i * 2] = this.positions[s * 2]!;
      xy[i * 2 + 1] = this.positions[s * 2 + 1]!;
    });
    return xy;
  }

  private rebuildBadges() {
    const { schema, scene } = this;
    if (!schema || !scene) return;
    const slotOf = new Map<number, number>();
    this.tables.forEach((t, s) => slotOf.set(t, s));
    const items = [];
    for (const m of resolveMarkers(schema, this.comments)) {
      const slot = slotOf.get(m.table);
      if (slot !== undefined) items.push({ slot, column: m.column, anchor: m.anchor, count: m.open });
    }
    this.badgeItems = items;
    this.badges = placeBadges(items, scene.sizes, this.atlas);
    this.renderer.setBadges(this.badges.length > 0 ? buildBadges(this.badges, this.atlas, this.renderer.theme) : null);
  }

  private setLines() {
    if (!this.schema || !this.scene) return;
    this.lineRefs = [];
    this.lines = buildLines(this.schema, this.scene, this.renderer.theme, this.lineRefs);
    this.renderer.setLines(this.lines);
    const k = this.selectedRef === null ? -1 : this.lineRefs.indexOf(this.selectedRef);
    this.renderer.highlightLine = k < 0 ? null : k;
    this.updateBands();
  }

  /** Accent bands over the endpoint rows of the selected relationship. */
  private updateBands() {
    const { schema, scene, selectedRef } = this;
    this.renderer.setRowBands(schema && scene && selectedRef !== null ? buildRowBands(schema, scene, this.renderer.theme, selectedRef) : null);
  }

  private setRef(ref: number | null) {
    if (ref === this.selectedRef) return;
    this.selectedRef = ref;
    const k = ref === null ? -1 : this.lineRefs.indexOf(ref);
    this.renderer.highlightLine = k < 0 ? null : k;
    this.updateBands();
    this.applyFocus();
    this.invalidate();
    this.onRefChange?.(ref);
  }

  /**
   * Focus mode (MongoGram `applyHighlight`): with a selection, the selected tables and the tables linked to them stay
   * as they are and everything else is dimmed; with a selected relationship, its two tables stay. The dimming is a
   * uniform and per-table state texels, so only the selected and linked tables are touched.
   */
  private applyFocus() {
    const r = this.renderer;
    const next = relatedSlots(this.lines, this.selected, this.selectedRef === null ? null : this.lineRefs.indexOf(this.selectedRef));
    for (const s of this.related) if (!next.has(s)) r.setState(s, this.selected.has(s) ? 1 : 0);
    for (const s of next) r.setState(s, this.selected.has(s) ? 1 : 2);
    this.related = next;
    r.focus = this.selected.size > 0 || this.selectedRef !== null;
  }

  private updateGroups() {
    if (!this.schema || !this.scene) return;
    this.renderer.setGroups(buildGroups(this.schema, this.scene, this.positions, this.atlas, this.renderer.theme));
  }

  private setMarquee(x0: number, y0: number, x1: number, y1: number) {
    const b = new Builder(this.atlas, 1);
    const color = this.renderer.theme.selection;
    b.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0), rgba(color, 0.1), rgba(color), 0, NO_SLOT);
    this.renderer.setOverlay(b.rects);
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.renderer.resize(Math.max(1, r.width), Math.max(1, r.height), window.devicePixelRatio || 1);
    this.invalidate();
  }

  private world(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [this.camera.x + (e.clientX - r.left) / this.camera.zoom, this.camera.y + (e.clientY - r.top) / this.camera.zoom];
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) this.zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else this.panBy(e.deltaX, e.deltaY);
  };

  private onPointerDown = (e: PointerEvent) => {
    this.settle();
    this.canvas.focus({ preventScroll: true });
    if (e.button === 0 && this.badges.length > 0 && !this.space) {
      const [bx, by] = this.world(e);
      const badge = this.hitBadge(bx, by);
      if (badge) {
        this.onBadgeClick?.(badge.anchor);
        return;
      }
    }
    if (e.button === 1 || (e.button === 0 && this.space)) {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { kind: "pan", x: e.clientX, y: e.clientY };
      this.canvas.style.cursor = "grabbing";
      return;
    }
    if (e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const [wx, wy] = this.world(e);
    const slot = this.hit(wx, wy);
    const toggle = e.metaKey || e.ctrlKey || e.shiftKey;
    if (slot === null) {
      if (!toggle) {
        this.setRef(null);
        this.select([]);
        const line = this.hitLine(wx, wy);
        if (line !== null) this.setRef(line);
      }
      this.drag = { kind: "marquee", x: e.clientX, y: e.clientY, wx, wy, base: new Set(toggle ? this.selected : []), started: false };
      return;
    }
    let collapse = false;
    if (toggle) {
      const next = new Set(this.selected);
      if (!next.delete(slot)) next.add(slot);
      this.select(next);
      if (!this.selected.has(slot)) return;
    } else if (!this.selected.has(slot)) {
      this.select([slot]);
    } else {
      collapse = this.selected.size > 1;
    }
    const slots = [...this.selected].sort((a, b) => a - b);
    this.drag = { kind: "move", slot, x: e.clientX, y: e.clientY, slots, from: this.gather(slots), started: false, collapse };
  };

  private onPointerMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d) {
      if (this.badges.length > 0 && !this.space) {
        const [x, y] = this.world(e);
        this.canvas.style.cursor = this.hitBadge(x, y) ? "pointer" : "";
      }
      return;
    }
    if (d.kind === "pan") {
      this.panBy(d.x - e.clientX, d.y - e.clientY);
      d.x = e.clientX;
      d.y = e.clientY;
      return;
    }
    if (!d.started) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
      d.started = true;
    }
    if (d.kind === "move") {
      const dx = Math.round((e.clientX - d.x) / this.camera.zoom);
      const dy = Math.round((e.clientY - d.y) / this.camera.zoom);
      const xy = d.from.map((v, i) => Math.round(v + (i % 2 === 0 ? dx : dy)));
      this.moveTables(d.slots, xy);
    } else {
      const [x, y] = this.world(e);
      this.setMarquee(d.wx, d.wy, x, y);
      this.select(new Set([...d.base, ...this.grid.queryRect(d.wx, d.wy, x, y)]));
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === "pan") {
      this.canvas.style.cursor = this.space ? "grab" : "";
    } else if (d.kind === "marquee") {
      this.renderer.setOverlay(null);
      this.invalidate();
    } else if (!d.started) {
      if (d.collapse && e.type === "pointerup") this.select([d.slot]);
    } else {
      const to = this.gather(d.slots);
      if (to.some((v, i) => v !== d.from[i])) {
        const move = { slots: d.slots, from: d.from, to };
        this.arrowAt = 0;
        this.history.push(move);
        this.onMoved?.(move);
      }
    }
  };

  private onContextMenuEvent = (e: MouseEvent) => {
    const [x, y] = this.world(e);
    const hit = this.hitRow(x, y);
    if (hit && this.onContextMenu?.(hit, e.clientX, e.clientY)) e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    const handled = this.handleKey(e, mod);
    if (handled) e.preventDefault();
  };

  private handleKey(e: KeyboardEvent, mod: boolean): boolean {
    this.settle();
    const { width, height } = this.renderer;
    if (e.code === "Space" && !mod) {
      this.space = true;
      if (!this.drag) this.canvas.style.cursor = "grab";
      return true;
    }
    if (e.key.startsWith("Arrow") && !mod && !e.altKey) {
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      this.nudge(dx, dy);
      return true;
    }
    if (e.key === "Escape") {
      this.setRef(null);
      this.select([]);
      return true;
    }
    if (mod) {
      if (e.code === "KeyA") this.selectAll();
      else if (e.code === "KeyZ") (e.shiftKey ? this.redo() : this.undo());
      else if (e.code === "KeyY" && e.ctrlKey) this.redo();
      else if (e.code === "Digit0") this.zoomAt(1 / this.camera.zoom, width / 2, height / 2);
      else if (e.code === "Equal" || e.key === "+") this.zoomAt(KEY_ZOOM, width / 2, height / 2);
      else if (e.code === "Minus") this.zoomAt(1 / KEY_ZOOM, width / 2, height / 2);
      else return false;
      return true;
    }
    if (e.shiftKey && e.code === "Digit1") this.fit();
    else if (e.shiftKey && e.code === "Digit2") this.fitSlots(this.selected);
    else return false;
    return true;
  }

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === "Space") this.onBlur();
  };

  private onBlur = () => {
    this.space = false;
    if (!this.drag) this.canvas.style.cursor = "";
  };
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
