import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { PngWriter, chunk, crc32 } from "./png";

/** Splits a PNG into its chunks. */
function chunks(bytes: Uint8Array): { type: string; data: Uint8Array; crc: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  for (let at = 8; at < bytes.length; ) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    out.push({ type, data: bytes.subarray(at + 8, at + 8 + len), crc: view.getUint32(at + 8 + len) });
    at += 12 + len;
  }
  return out;
}

describe("crc32", () => {
  it("matches the known check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("can continue", () => {
    const b = new TextEncoder().encode("123456789");
    expect(crc32(b.subarray(4), crc32(b.subarray(0, 4)))).toBe(0xcbf43926);
  });
});

describe("chunk", () => {
  it("frames the data with length and checksum", () => {
    const c = chunk("IEND", new Uint8Array(0));
    expect([...c]).toEqual([0, 0, 0, 0, 73, 69, 78, 68, 0xae, 0x42, 0x60, 0x82]);
  });
});

describe("PngWriter", () => {
  it("writes a valid PNG whose pixels round-trip", async () => {
    const w = 3;
    const h = 5;
    const pixels = new Uint8Array(w * h * 4).map((_, i) => (i * 7) & 255);
    const png = new PngWriter(w, h, 144);
    await png.writeRows(pixels.subarray(0, 2 * w * 4), 2); // strips of different heights
    await png.writeRows(pixels.subarray(2 * w * 4), 3);
    const bytes = new Uint8Array(await (await png.finish()).arrayBuffer());
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const cs = chunks(bytes);
    expect(cs.map((c) => c.type)).toEqual(["IHDR", "pHYs", ...cs.slice(2, -1).map(() => "IDAT"), "IEND"]);
    for (const c of cs) expect(c.crc).toBe(crc32(new Uint8Array([...new TextEncoder().encode(c.type), ...c.data])));
    const ihdr = new DataView(cs[0]!.data.buffer, cs[0]!.data.byteOffset);
    expect([ihdr.getUint32(0), ihdr.getUint32(4), ...cs[0]!.data.subarray(8)]).toEqual([w, h, 8, 6, 0, 0, 0]);
    expect(new DataView(cs[1]!.data.buffer, cs[1]!.data.byteOffset).getUint32(0)).toBe(5669); // 144 dpi
    const idat = Buffer.concat(cs.filter((c) => c.type === "IDAT").map((c) => c.data));
    const raw = inflateSync(idat);
    expect(raw.length).toBe(h * (1 + w * 4));
    for (let y = 0; y < h; y++) {
      expect(raw[y * (1 + w * 4)]).toBe(0);
      expect([...raw.subarray(y * (1 + w * 4) + 1, (y + 1) * (1 + w * 4))]).toEqual([...pixels.subarray(y * w * 4, (y + 1) * w * 4)]);
    }
  });

  it("refuses an incomplete picture", async () => {
    const png = new PngWriter(2, 2);
    await png.writeRows(new Uint8Array(8), 1);
    await expect(png.finish()).rejects.toThrow(/1 of 2/);
  });

  it("refuses extra rows", async () => {
    const png = new PngWriter(1, 1);
    await expect(png.writeRows(new Uint8Array(8), 2)).rejects.toThrow(/too many/);
    await png.abort();
  });
});
