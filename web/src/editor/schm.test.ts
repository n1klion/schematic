import { StringStream } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { schmStream } from "./schm";

/** Tokens of `text` as `[text, type]` pairs (whitespace skipped), state carried across lines. */
function tokens(text: string): [string, string][] {
  const state = schmStream.startState!(2);
  const out: [string, string][] = [];
  for (const line of text.split("\n")) {
    const stream = new StringStream(line, 2, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const type = schmStream.token(stream, state);
      if (stream.pos === stream.start) throw new Error("tokenizer did not advance");
      if (type) out.push([stream.current(), type]);
    }
  }
  return out;
}

const types = (text: string, only: string) => tokens(text).filter(([, t]) => t === only).map(([w]) => w);

describe("schm tokenizer", () => {
  it("marks statement keywords and names", () => {
    expect(tokens("postgres main {")).toEqual([
      ["postgres", "keyword"],
      ["main", "definition"],
      ["{", "bracket"],
    ]);
    const t = tokens("postgres db {\n  materialized view mv [from: a] {\n  }\n}");
    expect(t).toContainEqual(["materialized", "keyword"]);
    expect(t).toContainEqual(["view", "keyword"]);
    expect(t).toContainEqual(["mv", "definition"]);
  });

  it("separates columns, types and settings", () => {
    const t = tokens("postgres d {\n  table t {\n    email varchar(255) [unique, not null, default: 'x']\n  }\n}");
    expect(t).toContainEqual(["email", "definition"]);
    expect(t).toContainEqual(["varchar", "typeName"]);
    expect(t).toContainEqual(["255", "number"]);
    expect(types("postgres d {\n table t {\n a int [unique, not null]\n}\n}", "setting")).toEqual(["unique", "not", "null"]);
    expect(t).toContainEqual(["'x'", "string"]);
  });

  it("multi-word types stay types", () => {
    expect(types("postgres d {\n table t {\n at timestamp with time zone [not null]\n}\n}", "typeName")).toEqual([
      "timestamp",
      "with",
      "time",
      "zone",
    ]);
  });

  it("comments: line and block, across lines", () => {
    expect(tokens("// hi there")).toEqual([["// hi there", "comment"]]);
    const t = tokens("/* a\n b */ table");
    expect(t[0]).toEqual(["/* a", "comment"]);
    expect(t[1]).toEqual([" b */", "comment"]);
    expect(t[2]).toEqual(["table", "variableName"]);
  });

  it("strings: single, multi-line and quoted identifiers", () => {
    const t = tokens("project p {\n  note: '''line one\n  it's line two'''\n}\ndiagram \"My view\" {}");
    expect(t).toContainEqual(["note", "keyword"]);
    expect(types("project p {\n  note: '''a\n  b'''\n}", "string")).toEqual(["'''a", "  b'''"]);
    expect(t).toContainEqual(['"My view"', "quoted"]);
    expect(tokens("'it\\'s'")).toEqual([["'it\\'s'", "string"]]);
  });

  it("colors, expressions, numbers and booleans", () => {
    const t = tokens("a b [color: #3b82f6, default: `now()`, x: -1.5, y: true]");
    expect(t).toContainEqual(["#3b82f6", "color"]);
    expect(t).toContainEqual(["`now()`", "expr"]);
    expect(t).toContainEqual(["-1.5", "number"]);
    expect(t).toContainEqual(["true", "atom"]);
  });

  it("relationship operators", () => {
    expect(types("ref: a.x > b.id", "operator")).toEqual([">"]);
    expect(types("ref: a.x <> b.id", "operator")).toEqual(["<>"]);
    expect(types("ref: a.x - b.id", "operator")).toEqual(["-"]);
    expect(types("c int [ref: < b.id]", "operator")).toEqual(["<"]);
  });

  it("identifiers starting with a digit are not numbers", () => {
    expect(tokens("postgres d {\n table t {\n 2fa_enabled boolean\n}\n}")).toContainEqual(["2fa_enabled", "definition"]);
  });

  it("table keywords inside a table body are column names", () => {
    const t = tokens("postgres d {\n table t {\n table text\n indexes {\n (a, b desc)\n}\n}\n}");
    expect(t).toContainEqual(["table", "definition"]);
    expect(t).toContainEqual(["indexes", "keyword"]);
    expect(t).toContainEqual(["desc", "keyword"]);
  });

  it("settings span several lines", () => {
    const t = tokens("postgres d {\n table t {\n a int [\n pk,\n unique\n ]\n b text\n}\n}");
    expect(t).toContainEqual(["pk", "setting"]);
    expect(t).toContainEqual(["unique", "setting"]);
    expect(t).toContainEqual(["b", "definition"]);
  });
});
