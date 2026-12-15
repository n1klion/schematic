/** Top-left of a popup of `w` x `h` opened at `(x, y)`, moved so that it stays inside a `vw` x `vh` viewport (with `margin`). */
export function clampMenu(x: number, y: number, w: number, h: number, vw: number, vh: number, margin = 4): { left: number; top: number } {
  const left = Math.max(margin, Math.min(x, vw - w - margin));
  const top = Math.max(margin, Math.min(y, vh - h - margin));
  return { left, top };
}
