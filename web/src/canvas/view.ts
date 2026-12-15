// The diagram view: owns the renderer and the camera, turns pointer input into pan, zoom and table drags.

import type { Schema } from "../model";
import { GlyphAtlas } from "../render/glyphs";
import { type Camera, Renderer } from "../render/renderer";
import { type Scene, buildGroups, buildLines, buildScene } from "../render/scene";
import { type Theme, light } from "../render/theme";

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 4;

export interface FrameStats {
  /** CPU time of the last `render` call, ms. */
  cpu: number;
}

export class View {
  readonly atlas = new GlyphAtlas();
  readonly renderer: Renderer;
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  schema: Schema | null = null;
  scene: Scene | null = null;
  positions = new Float32Array(0);
  selected = new Set<number>();
  stats: FrameStats = { cpu: 0 };
  /** Called after a drag ends with the moved slot. */
  onMoved: ((slot: number) => void) | null = null;
  private frame = 0;
  private drag: { slot: number; dx: number; dy: number } | { pan: true; x: number; y: number } | null = null;
  private resizeObserver: ResizeObserver;

  constructor(
    readonly canvas: HTMLCanvasElement,
    theme: Theme = light,
  ) {
    this.renderer = new Renderer(canvas, this.atlas, theme);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
  }

  dispose() {
    this.resizeObserver.disconnect();
    cancelAnimationFrame(this.frame);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
  }

  /** Shows `tables` (schema indices) at `positions` (`[x, y]` per table); `sizes` are `[w, h]` per schema table. */
  show(schema: Schema, tables: Uint32Array, sizes: Float64Array, positions: Float64Array) {
    this.schema = schema;
    this.scene = buildScene(schema, tables, sizes, this.atlas, this.renderer.theme);
    this.positions = Float32Array.from(positions);
    this.selected.clear();
    this.renderer.setScene(this.scene, this.positions);
    this.renderer.setLines(buildLines(schema, this.scene, this.renderer.theme));
    this.updateGroups();
    this.fit();
  }

  /** Zooms to show the whole diagram. */
  fit() {
    const s = this.scene;
    if (!s || s.tables.length === 0) return this.invalidate();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < s.tables.length; i++) {
      x0 = Math.min(x0, this.positions[i * 2]!);
      y0 = Math.min(y0, this.positions[i * 2 + 1]!);
      x1 = Math.max(x1, this.positions[i * 2]! + s.sizes[i * 2]!);
      y1 = Math.max(y1, this.positions[i * 2 + 1]! + s.sizes[i * 2 + 1]!);
    }
    const pad = 80;
    const { width, height } = this.renderer;
    const zoom = clamp(Math.min(width / (x1 - x0 + 2 * pad), height / (y1 - y0 + 2 * pad)), MIN_ZOOM, 1);
    this.camera = { zoom, x: (x0 + x1) / 2 - width / zoom / 2, y: (y0 + y1) / 2 - height / zoom / 2 };
    this.invalidate();
  }

  /** The slot under a world point, topmost first. */
  hit(x: number, y: number): number | null {
    const s = this.scene;
    if (!s) return null;
    for (const slot of [...this.renderer.top].reverse()) if (this.inside(slot, x, y)) return slot;
    for (let slot = s.tables.length - 1; slot >= 0; slot--) if (this.inside(slot, x, y)) return slot;
    return null;
  }

  moveTable(slot: number, x: number, y: number) {
    this.positions[slot * 2] = x;
    this.positions[slot * 2 + 1] = y;
    this.renderer.setPosition(slot, x, y);
    this.updateGroups();
    this.invalidate();
  }

  select(slots: Iterable<number>) {
    for (const s of this.selected) this.renderer.setSelected(s, false);
    this.selected = new Set(slots);
    for (const s of this.selected) this.renderer.setSelected(s, true);
    this.invalidate();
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

  private inside(slot: number, x: number, y: number): boolean {
    const s = this.scene!;
    const px = this.positions[slot * 2]!;
    const py = this.positions[slot * 2 + 1]!;
    return x >= px && y >= py && x <= px + s.sizes[slot * 2]! && y <= py + s.sizes[slot * 2 + 1]!;
  }

  private updateGroups() {
    if (!this.schema || !this.scene) return;
    this.renderer.setGroups(buildGroups(this.schema, this.scene, this.positions, this.atlas, this.renderer.theme));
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
    if (e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.world(e);
    const slot = this.hit(x, y);
    if (slot === null) {
      this.select([]);
      this.drag = { pan: true, x: e.clientX, y: e.clientY };
      return;
    }
    this.select([slot]);
    this.renderer.top = [slot];
    this.drag = { slot, dx: x - this.positions[slot * 2]!, dy: y - this.positions[slot * 2 + 1]! };
  };

  private onPointerMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d) return;
    if ("pan" in d) {
      this.panBy(d.x - e.clientX, d.y - e.clientY);
      d.x = e.clientX;
      d.y = e.clientY;
    } else {
      const [x, y] = this.world(e);
      this.moveTable(d.slot, Math.round(x - d.dx), Math.round(y - d.dy));
    }
  };

  private onPointerUp = () => {
    const d = this.drag;
    this.drag = null;
    if (d && "slot" in d) this.onMoved?.(d.slot);
  };
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
