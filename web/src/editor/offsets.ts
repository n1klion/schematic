// The core reports positions as byte offsets into the UTF-8 text; the editor counts UTF-16 code units.

const NON_ASCII = /[^\x00-\x7f]/;
/** Characters between two checkpoints; a lookup scans at most this many. */
const STEP = 256;

/** Number of UTF-8 bytes of the code unit at `i` (a surrogate pair counts 4 on its first unit and 0 on the second). */
function unitBytes(text: string, i: number): number {
  const c = text.charCodeAt(i);
  if (c < 0x80) return 1;
  if (c < 0x800) return 2;
  if (c >= 0xd800 && c < 0xdc00) {
    const d = text.charCodeAt(i + 1);
    if (d >= 0xdc00 && d < 0xe000) return 4;
    return 3;
  }
  if (c >= 0xdc00 && c < 0xe000) return i > 0 && isHigh(text.charCodeAt(i - 1)) ? 0 : 3;
  return 3;
}

const isHigh = (c: number) => c >= 0xd800 && c < 0xdc00;

export interface OffsetMap {
  /** UTF-16 index of a UTF-8 byte offset. An offset inside a character maps to the start of that character;
   * offsets past the end map to the end of the text. */
  toIndex(byte: number): number;
  /** UTF-8 byte offset of a UTF-16 index. */
  toByte(index: number): number;
}

const identity = (length: number): OffsetMap => ({
  toIndex: (b) => Math.max(0, Math.min(b, length)),
  toByte: (i) => Math.max(0, Math.min(i, length)),
});

/** Builds the map for `text`. Pure ASCII text (the usual case) needs no tables; otherwise one pass records
 * a checkpoint every STEP characters, so a lookup is a binary search plus a short scan. */
export function createOffsetMap(text: string): OffsetMap {
  if (!NON_ASCII.test(text)) return identity(text.length);
  const n = text.length;
  // bytesAt[k] = UTF-8 bytes before UTF-16 index k * STEP.
  const bytesAt: number[] = [0];
  let bytes = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && i % STEP === 0) bytesAt.push(bytes);
    bytes += unitBytes(text, i);
  }
  const total = bytes;
  return {
    toIndex(byte) {
      if (byte <= 0) return 0;
      if (byte >= total) return n;
      let lo = 0;
      let hi = bytesAt.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bytesAt[mid]! <= byte) lo = mid;
        else hi = mid - 1;
      }
      let i = lo * STEP;
      let b = bytesAt[lo]!;
      while (i < n) {
        const w = unitBytes(text, i);
        if (b + w > byte) {
          // Inside a surrogate pair `i` is the high unit, which is the start of the character.
          return i;
        }
        b += w;
        i++;
      }
      return n;
    },
    toByte(index) {
      if (index <= 0) return 0;
      if (index >= n) return total;
      const k = Math.floor(index / STEP);
      let b = bytesAt[k]!;
      for (let i = k * STEP; i < index; i++) b += unitBytes(text, i);
      return b;
    },
  };
}
