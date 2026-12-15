// In-browser rendering benchmark: `await schematic.bench()` in the console.

import type { View } from "./view";

export interface BenchResult {
  frames: number;
  /** Interval between animation frames, ms (16.7 = 60 fps). */
  interval: { avg: number; p95: number; max: number };
  /** CPU time of `render`, ms. */
  cpu: { avg: number; p95: number };
  /** `render` + `gl.finish()`, ms: an upper bound of GPU time per frame. */
  gpu: { avg: number; p95: number };
}

export async function bench(view: View, { frames = 180 } = {}): Promise<Record<string, BenchResult>> {
  const out: Record<string, BenchResult> = {};
  view.fit();
  const start = { ...view.camera };
  out.panFit = await run(view, frames, (i) => view.panBy(Math.sin(i / 10) * 20, Math.cos(i / 10) * 20));
  view.camera = { ...start };
  out.zoom = await run(view, frames, (i) => {
    const z = start.zoom * Math.pow(30, (1 - Math.cos((i / frames) * Math.PI * 2)) / 2);
    view.zoomAt(z / view.camera.zoom, view.renderer.width / 2, view.renderer.height / 2);
  });
  view.camera = { ...start };
  view.zoomAt(1 / start.zoom, view.renderer.width / 2, view.renderer.height / 2);
  out.pan100 = await run(view, frames, (i) => view.panBy(Math.sin(i / 10) * 30, 8));
  const slot = view.hit(view.camera.x + view.renderer.width / 2 / view.camera.zoom, view.camera.y + view.renderer.height / 2 / view.camera.zoom) ?? 0;
  const x0 = view.positions[slot * 2]!;
  const y0 = view.positions[slot * 2 + 1]!;
  view.renderer.top = [slot];
  out.drag100 = await run(view, frames, (i) => view.moveTable(slot, x0 + Math.sin(i / 15) * 200, y0 + Math.cos(i / 15) * 100));
  view.moveTable(slot, x0, y0);
  view.fit();
  return out;
}

async function run(view: View, frames: number, step: (i: number) => void): Promise<BenchResult> {
  const gl = view.renderer.gl;
  const intervals: number[] = [];
  const cpu: number[] = [];
  const gpu: number[] = [];
  let last = await nextFrame();
  for (let i = 0; i < frames; i++) {
    step(i);
    const t0 = performance.now();
    view.draw();
    const t1 = performance.now();
    gl.finish();
    const t2 = performance.now();
    cpu.push(t1 - t0);
    gpu.push(t2 - t0);
    const now = await nextFrame();
    intervals.push(now - last);
    last = now;
  }
  return { frames, interval: { ...stats(intervals), max: Math.max(...intervals) }, cpu: stats(cpu), gpu: stats(gpu) };
}

function nextFrame(): Promise<number> {
  return new Promise((r) => requestAnimationFrame(r));
}

function stats(v: number[]) {
  const s = [...v].sort((a, b) => a - b);
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  return { avg: round(avg), p95: round(s[Math.floor(s.length * 0.95)] ?? 0) };
}

function round(v: number) {
  return Math.round(v * 100) / 100;
}
