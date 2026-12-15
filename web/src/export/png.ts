// A streaming PNG encoder. The picture is fed in strips of whole scanlines; each strip goes through the platform's
// zlib (`CompressionStream`) as it arrives, so a very large picture never exists as one raw bitmap or one canvas.

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let crcTable: Uint32Array | null = null;

/** CRC-32 of `bytes` (the PNG chunk checksum), continuing from `crc` (0 to start). */
export function crc32(bytes: Uint8Array, crc = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** One chunk: length, type, data, CRC over type and data. */
export function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function u32(...values: number[]): Uint8Array {
  const b = new Uint8Array(values.length * 4);
  const v = new DataView(b.buffer);
  values.forEach((x, i) => v.setUint32(i * 4, x));
  return b;
}

export class PngWriter {
  private parts: Uint8Array[] = [];
  private writer: WritableStreamDefaultWriter<Uint8Array<ArrayBuffer>>;
  private drained: Promise<void>;
  private rows = 0;

  /** `dpi` is stored as the physical size (a 2x export is a 144 dpi image: it opens at the diagram's own size). */
  constructor(
    readonly width: number,
    readonly height: number,
    dpi = 72,
  ) {
    const header = new Uint8Array(13);
    header.set(u32(width, height));
    header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, adaptive filtering, no interlace
    this.parts.push(new Uint8Array(SIGNATURE), chunk("IHDR", header));
    if (dpi !== 72) this.parts.push(chunk("pHYs", new Uint8Array([...u32(Math.round(dpi / 0.0254), Math.round(dpi / 0.0254)), 1])));
    const z = new CompressionStream("deflate");
    this.writer = z.writable.getWriter();
    const reader = z.readable.getReader();
    // Read as the compressor produces: if nobody reads, `write` stops at its backpressure.
    this.drained = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        this.parts.push(chunk("IDAT", value));
      }
    })();
  }

  /** Appends `count` scanlines of RGBA, top row first (`rgba.length` is `count * width * 4`). */
  async writeRows(rgba: Uint8Array, count: number): Promise<void> {
    const stride = this.width * 4;
    if (rgba.length < count * stride || this.rows + count > this.height) throw new Error("png: too many rows");
    const raw = new Uint8Array(count * (stride + 1));
    for (let y = 0; y < count; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); // filter byte 0: none
    this.rows += count;
    await this.writer.write(raw);
  }

  async finish(): Promise<Blob> {
    if (this.rows !== this.height) throw new Error(`png: ${this.rows} of ${this.height} rows written`);
    await this.writer.close();
    await this.drained;
    this.parts.push(chunk("IEND", new Uint8Array(0)));
    return new Blob(this.parts as BlobPart[], { type: "image/png" });
  }

  /** Gives up: stops the compressor. */
  async abort(): Promise<void> {
    await this.writer.abort().catch(() => {});
    await this.drained.catch(() => {});
  }
}
