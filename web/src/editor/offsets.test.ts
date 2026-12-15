import { describe, expect, it } from "vitest";
import { createOffsetMap } from "./offsets";

describe("offset map", () => {
  it("is the identity for ASCII", () => {
    const m = createOffsetMap("hello world");
    expect(m.toIndex(6)).toBe(6);
    expect(m.toByte(6)).toBe(6);
    expect(m.toIndex(99)).toBe(11);
    expect(m.toIndex(-3)).toBe(0);
  });

  it("converts two- and three-byte characters", () => {
    const text = "a é b 日本 c";
    const m = createOffsetMap(text);
    const bytes = new TextEncoder().encode(text);
    // every character boundary round-trips
    let byte = 0;
    for (let i = 0; i <= text.length; i++) {
      expect(m.toByte(i)).toBe(byte);
      expect(m.toIndex(byte)).toBe(i);
      if (i < text.length) byte += new TextEncoder().encode(text[i]!).length;
    }
    expect(byte).toBe(bytes.length);
  });

  it("counts a surrogate pair as 4 bytes and 2 units", () => {
    const text = "x😀y";
    const m = createOffsetMap(text);
    expect(m.toIndex(1)).toBe(1);
    expect(m.toIndex(5)).toBe(3);
    expect(m.toIndex(3)).toBe(1); // inside the emoji: its start
    expect(m.toByte(3)).toBe(5);
    expect(m.toIndex(6)).toBe(4);
  });

  it("maps an offset inside a multi-byte character to its start", () => {
    const m = createOffsetMap("éé");
    expect(m.toIndex(1)).toBe(0);
    expect(m.toIndex(2)).toBe(1);
    expect(m.toIndex(3)).toBe(1);
  });

  it("clamps past the end", () => {
    const m = createOffsetMap("é");
    expect(m.toIndex(100)).toBe(1);
    expect(m.toByte(100)).toBe(2);
  });

  it("works across checkpoints in long text", () => {
    const text = "// ключ\n".repeat(500) + "table t";
    const m = createOffsetMap(text);
    const enc = new TextEncoder();
    for (const i of [0, 255, 256, 257, 1000, 2047, 2048, 3500, text.length]) {
      const b = enc.encode(text.slice(0, i)).length;
      expect(m.toByte(i)).toBe(b);
      expect(m.toIndex(b)).toBe(i);
    }
  });
});
