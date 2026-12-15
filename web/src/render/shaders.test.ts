import { describe, expect, it } from "vitest";
import { SHADER_SOURCES } from "./renderer";

// Keywords and words reserved for future use in GLSL ES 3.00 (a context-free check for what a real compiler rejects).
const RESERVED = [
  "attribute", "varying", "coherent", "volatile", "restrict", "readonly", "writeonly", "resource", "atomic_uint", "noperspective",
  "patch", "sample", "subroutine", "common", "partition", "active", "asm", "class", "union", "enum", "typedef", "template", "this",
  "goto", "inline", "noinline", "public", "static", "extern", "external", "interface", "long", "short", "half", "fixed", "unsigned",
  "superp", "input", "output", "hvec2", "hvec3", "hvec4", "fvec2", "fvec3", "fvec4", "sampler3DRect", "filter", "sizeof", "cast",
  "namespace", "using", "double", "dvec2", "dvec3", "dvec4",
];

describe("shader sources", () => {
  for (const [name, src] of Object.entries(SHADER_SOURCES)) {
    it(`${name} uses no reserved GLSL words as identifiers`, () => {
      const code = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      const words = new Set(code.match(/[A-Za-z_]\w*/g));
      expect(RESERVED.filter((w) => words.has(w))).toEqual([]);
      expect(code).not.toMatch(/\$\{|undefined|NaN/); // an unresolved template constant
    });
  }
});
