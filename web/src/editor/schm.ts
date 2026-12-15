// The .schm language for CodeMirror: a stream tokenizer (incremental by line, so it scales to huge files).

import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { DB_KEYWORDS, TOP_KEYWORDS } from "./vocab";

type Frame = "db" | "table" | "enum" | "indexes" | "ref" | "group" | "project" | "other";
type Kind = "" | "keyword" | "header" | "column" | "ref" | "other";

export interface SchmState {
  /** Inside a block comment. */
  block: boolean;
  /** Inside a `'''` string. */
  triple: boolean;
  /** Open `{` blocks, innermost last. Empty is the top level. */
  stack: Frame[];
  /** Depth of `[` and `(`. */
  bracket: number;
  paren: number;
  /** The next word starts a statement. */
  first: boolean;
  /** Words seen in the current statement (outside brackets). */
  words: number;
  head: string;
  kind: Kind;
  /** Inside `[...]` at a setting name (rather than its value). */
  key: boolean;
}

const TABLE_LIKE = new Set(["table", "collection", "embed", "view", "materialized", "dictionary"]);
const DB_MEMBERS = new Set([...TABLE_LIKE, "enum", "ref"]);
const DBS = new Set<string>(DB_KEYWORDS);
const TOP = new Set<string>(TOP_KEYWORDS);
const ATOMS = new Set(["true", "false", "null"]);
const INDEX_ORDERS = new Set(["asc", "desc", "text", "hashed", "2dsphere", "2d"]);

const frameOf = (stack: Frame[]): Frame | "top" => stack[stack.length - 1] ?? "top";

function newStatement(s: SchmState) {
  s.first = true;
  s.words = 0;
  s.head = "";
  s.kind = "";
  s.key = false;
}

/** The frame a `{` opens, from the statement before it. */
function openFrame(s: SchmState, parent: Frame | "top"): Frame {
  if (parent === "table") return s.head === "indexes" && s.kind === "keyword" ? "indexes" : "table";
  if (parent === "db") {
    if (TABLE_LIKE.has(s.head)) return "table";
    if (s.head === "enum") return "enum";
    if (s.head === "ref") return "ref";
    return "other";
  }
  if (parent === "top") {
    if (DBS.has(s.head)) return "db";
    if (s.head === "project") return "project";
    if (s.head === "ref") return "ref";
    if (s.head === "group" || s.head === "diagram") return "group";
  }
  return "other";
}

const WORD = /^[\p{L}\p{N}_$]+/u;

function word(stream: Parameters<StreamParser<SchmState>["token"]>[0], s: SchmState): string | null {
  const text = stream.current();
  const lower = text.toLowerCase();
  const frame = frameOf(s.stack);
  if (s.bracket > 0) {
    if (s.key) return "setting";
    return ATOMS.has(lower) ? "atom" : "variableName";
  }
  if (s.paren > 0) {
    if (frame === "table" && s.kind === "column") return "typeName";
    return frame === "indexes" && INDEX_ORDERS.has(lower) ? "keyword" : "variableName";
  }
  if (s.first) {
    s.first = false;
    s.words = 1;
    s.head = lower;
    const colon = stream.match(/^\s*:/, false);
    const brace = stream.match(/^\s*\{/, false);
    switch (frame) {
      case "top":
        s.kind = TOP.has(lower) ? "keyword" : "other";
        return s.kind === "keyword" ? "keyword" : "variableName";
      case "db":
        s.kind = DB_MEMBERS.has(lower) ? "keyword" : "other";
        if (s.kind === "keyword" && lower === "ref") s.kind = "ref";
        return DB_MEMBERS.has(lower) ? "keyword" : colon && lower === "note" ? "keyword" : "variableName";
      case "table":
        if (colon && (lower === "note" || lower === "as")) {
          s.kind = "keyword";
          return "keyword";
        }
        if (lower === "indexes" && brace) {
          s.kind = "keyword";
          return "keyword";
        }
        s.kind = "column";
        return "definition";
      case "enum":
        s.kind = "other";
        return "definition";
      case "indexes":
        s.kind = "other";
        return "variableName";
      default:
        s.kind = colon && lower === "note" ? "keyword" : "other";
        return s.kind === "keyword" ? "keyword" : "variableName";
    }
  }
  s.words++;
  if (s.kind === "keyword" || s.kind === "ref") {
    if (s.head === "materialized" && s.words === 2 && lower === "view") return "keyword";
    if (s.head === "ref") return "variableName";
    if (s.head === "note" || s.head === "as") return "variableName";
    return "definition";
  }
  if (s.kind === "column") return "typeName";
  if (frame === "indexes" && INDEX_ORDERS.has(lower)) return "keyword";
  return "variableName";
}

export const schmStream: StreamParser<SchmState> = {
  name: "schm",
  startState: () => ({ block: false, triple: false, stack: [], bracket: 0, paren: 0, first: true, words: 0, head: "", kind: "", key: false }),
  copyState: (s) => ({ ...s, stack: s.stack.slice() }),
  token(stream, s) {
    if (s.block) {
      if (stream.match(/^.*?\*\//)) s.block = false;
      else stream.skipToEnd();
      return "comment";
    }
    if (s.triple) {
      if (stream.match(/^(?:[^'\\]|\\.|'(?!''))*'''/)) s.triple = false;
      else stream.skipToEnd();
      return "string";
    }
    if (stream.sol() && s.bracket === 0 && s.paren === 0) newStatement(s);
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      if (!stream.match(/^.*?\*\//)) {
        s.block = true;
        stream.skipToEnd();
      }
      return "comment";
    }
    if (stream.match("'''")) {
      if (!stream.match(/^(?:[^'\\]|\\.|'(?!''))*'''/)) {
        s.triple = true;
        stream.skipToEnd();
      }
      return "string";
    }
    if (stream.match(/^'(?:[^'\\]|\\.)*'?/)) return "string";
    if (stream.match(/^"[^"\n]*"?/)) return "quoted";
    if (stream.match(/^`[^`]*`?/)) return "expr";
    if (stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return "color";
    const ch = stream.peek();
    switch (ch) {
      case "{": {
        stream.next();
        s.stack.push(openFrame(s, frameOf(s.stack)));
        newStatement(s);
        return "bracket";
      }
      case "}":
        stream.next();
        s.stack.pop();
        s.bracket = 0;
        s.paren = 0;
        newStatement(s);
        return "bracket";
      case "[":
        stream.next();
        s.bracket++;
        s.key = true;
        return "bracket";
      case "]":
        stream.next();
        s.bracket = Math.max(0, s.bracket - 1);
        s.paren = 0;
        s.key = false;
        return "bracket";
      case "(":
        stream.next();
        s.paren++;
        return "bracket";
      case ")":
        stream.next();
        s.paren = Math.max(0, s.paren - 1);
        return "bracket";
      case ",":
        stream.next();
        if (s.paren === 0) {
          if (s.bracket > 0) s.key = true;
          else newStatement(s);
        }
        return "punctuation";
      case ";":
        stream.next();
        newStatement(s);
        return "punctuation";
      case ":":
        stream.next();
        if (s.bracket > 0) s.key = false;
        return "punctuation";
      case "=":
      case "*":
      case ".":
        stream.next();
        return "punctuation";
    }
    if (stream.match("<>") || stream.match(">") || stream.match("<")) return "operator";
    if (stream.match(/^-(?=\d)/)) {
      stream.match(/^\d+(\.\d+)?/);
      return "number";
    }
    if (stream.match("-")) return "operator";
    if (stream.match(/^\d+(\.\d+)?(?![\p{L}_$])/u)) return "number";
    if (stream.match(WORD)) return word(stream, s);
    stream.next();
    return null;
  },
  indent(s, textAfter, cx) {
    let depth = s.stack.length + (s.bracket > 0 || s.paren > 0 ? 1 : 0);
    if (/^\s*[}\])]/.test(textAfter)) depth = Math.max(0, depth - 1);
    return depth * cx.unit;
  },
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", "'", '"', "`"] },
    indentOnInput: /^\s*[}\])]$/,
  },
  tokenTable: {
    setting: t.propertyName,
    definition: t.definition(t.variableName),
    quoted: t.special(t.string),
    expr: t.special(t.string),
    color: t.color,
  },
};

export const schmLanguage = StreamLanguage.define(schmStream);
