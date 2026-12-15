// Uniform grid over slot rects: hit-testing and rectangle queries without scanning every table.

const CELL = 512;

export class Grid {
  /** `[x, y, w, h]` per slot. */
  private rects: number[] = [];
  /** Cell range `[cx0, cy0, cx1, cy1]` each slot is registered in; `cx0 > cx1` when it is in none. */
  private ranges: number[] = [];
  private cells = new Map<number, number[]>();

  constructor(private readonly cell = CELL) {}

  /** Removes everything. */
  clear() {
    this.rects = [];
    this.ranges = [];
    this.cells.clear();
  }

  /** Places `slot` at a rect, inserting it if it is new. Cheap when the slot stays within its cells. */
  update(slot: number, x: number, y: number, w: number, h: number) {
    const r = this.rects;
    r[slot * 4] = x;
    r[slot * 4 + 1] = y;
    r[slot * 4 + 2] = w;
    r[slot * 4 + 3] = h;
    const c = this.cell;
    const next = [Math.floor(x / c), Math.floor(y / c), Math.floor((x + w) / c), Math.floor((y + h) / c)] as const;
    const old = this.ranges.slice(slot * 4, slot * 4 + 4);
    if (old.length === 4 && old.every((v, i) => v === next[i])) return;
    if (old.length === 4) this.forCells(old as unknown as [number, number, number, number], (k) => this.remove(k, slot));
    this.forCells(next, (k) => {
      const list = this.cells.get(k);
      if (list) list.push(slot);
      else this.cells.set(k, [slot]);
    });
    for (let i = 0; i < 4; i++) this.ranges[slot * 4 + i] = next[i]!;
  }

  /** The topmost slot at a point: the highest slot index, except that slots in `top` (drawn last, in order) win. */
  query(x: number, y: number, top: readonly number[] = []): number | null {
    const list = this.cells.get(key(Math.floor(x / this.cell), Math.floor(y / this.cell)));
    if (!list) return null;
    let best: number | null = null;
    let bestTop = -1;
    for (const slot of list) {
      if (!this.contains(slot, x, y)) continue;
      const t = top.length > 0 ? top.indexOf(slot) : -1;
      if (t > bestTop || (t === bestTop && (best === null || slot > best))) {
        best = slot;
        bestTop = t;
      }
    }
    return best;
  }

  /** Slots whose rect intersects the rectangle, ascending. */
  queryRect(x0: number, y0: number, x1: number, y1: number): number[] {
    const [ax, bx] = x0 <= x1 ? [x0, x1] : [x1, x0];
    const [ay, by] = y0 <= y1 ? [y0, y1] : [y1, y0];
    const c = this.cell;
    const cx0 = Math.floor(ax / c);
    const cy0 = Math.floor(ay / c);
    const cx1 = Math.floor(bx / c);
    const cy1 = Math.floor(by / c);
    const found = new Set<number>();
    const take = (list: number[]) => {
      for (const slot of list) if (!found.has(slot) && this.intersects(slot, ax, ay, bx, by)) found.add(slot);
    };
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > this.cells.size) {
      // A huge query: walk the occupied cells instead of every cell in range.
      for (const [k, list] of this.cells) {
        const [cx, cy] = unkey(k);
        if (cx >= cx0 && cx <= cx1 && cy >= cy0 && cy <= cy1) take(list);
      }
    } else {
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const list = this.cells.get(key(cx, cy));
          if (list) take(list);
        }
      }
    }
    return [...found].sort((a, b) => a - b);
  }

  private contains(slot: number, x: number, y: number): boolean {
    const r = this.rects;
    const px = r[slot * 4]!;
    const py = r[slot * 4 + 1]!;
    return x >= px && y >= py && x <= px + r[slot * 4 + 2]! && y <= py + r[slot * 4 + 3]!;
  }

  private intersects(slot: number, x0: number, y0: number, x1: number, y1: number): boolean {
    const r = this.rects;
    const px = r[slot * 4]!;
    const py = r[slot * 4 + 1]!;
    return px <= x1 && py <= y1 && px + r[slot * 4 + 2]! >= x0 && py + r[slot * 4 + 3]! >= y0;
  }

  private forCells(range: readonly [number, number, number, number], f: (key: number) => void) {
    for (let cy = range[1]; cy <= range[3]; cy++) for (let cx = range[0]; cx <= range[2]; cx++) f(key(cx, cy));
  }

  private remove(k: number, slot: number) {
    const list = this.cells.get(k);
    if (!list) return;
    const i = list.indexOf(slot);
    if (i >= 0) {
      list[i] = list[list.length - 1]!;
      list.pop();
    }
    if (list.length === 0) this.cells.delete(k);
  }
}

const SPAN = 1 << 20;

function key(cx: number, cy: number): number {
  return (cx + SPAN / 2) * SPAN + (cy + SPAN / 2);
}

function unkey(k: number): [number, number] {
  const cy = k % SPAN;
  return [(k - cy) / SPAN - SPAN / 2, cy - SPAN / 2];
}
