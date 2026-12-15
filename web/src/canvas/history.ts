// Undo/redo stack of table moves.

/** A move of several slots: positions are `[x, y]` per slot, in the order of `slots`. */
export interface Move {
  slots: number[];
  from: Float32Array;
  to: Float32Array;
  /** An auto-arrange: undo and redo animate it and leave the selection alone, and it never merges with other moves. */
  arrange?: boolean;
}

export const MAX_HISTORY = 200;

export class History {
  private undos: Move[] = [];
  private redos: Move[] = [];

  get canUndo() {
    return this.undos.length > 0;
  }

  get canRedo() {
    return this.redos.length > 0;
  }

  /** The move `undo` would revert. */
  get last(): Move | undefined {
    return this.undos[this.undos.length - 1];
  }

  /** Records a move and drops the redo stack. With `merge`, a move of the same slots as the last one extends it
   * (keeping its `from`) instead of adding an entry. */
  push(move: Move, merge = false) {
    const last = this.last;
    if (merge && last && !last.arrange && !move.arrange && this.redos.length === 0 && sameSlots(last.slots, move.slots)) {
      last.to = move.to;
      return;
    }
    this.redos = [];
    this.undos.push(move);
    if (this.undos.length > MAX_HISTORY) this.undos.shift();
  }

  /** Pops the last move to revert (apply its `from`), or `null`. */
  undo(): Move | null {
    const m = this.undos.pop();
    if (!m) return null;
    this.redos.push(m);
    return m;
  }

  /** Pops the last undone move to apply again (apply its `to`), or `null`. */
  redo(): Move | null {
    const m = this.redos.pop();
    if (!m) return null;
    this.undos.push(m);
    return m;
  }

  clear() {
    this.undos = [];
    this.redos = [];
  }
}

function sameSlots(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}
