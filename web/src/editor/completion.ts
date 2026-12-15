// Context-aware completion for .schm. A heuristic scan of the text before the cursor decides where we are (statement
// start, `[settings]`, a column type, a `ref` path); names come from the last parsed model. Pure, so it is unit-testable.

import type { Engine, Schema, Table } from "../model";
import {
  COLUMN_SETTINGS,
  DB_MEMBERS,
  ENGINE_OF,
  GROUP_SETTINGS,
  INDEX_SETTINGS,
  REF_OPERATORS,
  REF_SETTINGS,
  TABLE_MEMBERS,
  TABLE_SETTINGS,
  TOP_KEYWORDS,
  TYPES,
} from "./vocab";

export interface Option {
  label: string;
  type: "keyword" | "property" | "type" | "class" | "namespace" | "variable" | "enum";
  detail?: string;
}

export interface Completions {
  /** Number of characters before the cursor that the chosen option replaces. */
  replace: number;
  options: Option[];
  /** The options stay valid while the replaced text is a plain word. */
  word: boolean;
}

interface Frame {
  /** First word of the statement that opened the block, lowercase. */
  head: string;
  /** Second word (the name), as written. */
  name: string;
  /** The block is a table-like body (a table, a collection, an embedded document, a view...). */
  tableLike: boolean;
}

interface Scan {
  frames: Frame[];
  /** Text of the current statement up to the cursor (outside brackets it starts after the last separator). */
  stmt: string;
  /** Text of the current setting inside `[...]` (after the last comma), or null outside brackets. */
  setting: string | null;
  /** Inside `(`...`)` that was opened in the current statement. */
  paren: number;
}

const TABLE_LIKE = new Set(["table", "collection", "embed", "view", "materialized", "dictionary"]);
const FIRST_WORD = /^\s*("[^"\n]*"|[^\s\[\]{}(),;:'"`]+)/;

function words(stmt: string): string[] {
  return stmt.trim().split(/\s+/).filter(Boolean);
}

/** Scans `before` (the text up to the cursor). Returns null inside a comment or a string. */
export function scan(before: string): Scan | null {
  const frames: Frame[] = [];
  let stmtStart = 0;
  let bracket = 0;
  let paren = 0;
  let settingStart = 0;
  const n = before.length;
  let i = 0;
  const openBlock = () => {
    const w = words(before.slice(stmtStart, i));
    const head = (w[0] ?? "").toLowerCase();
    const parent = frames[frames.length - 1];
    frames.push({
      head,
      name: w[1] ?? "",
      tableLike: parent?.tableLike ? head !== "indexes" : TABLE_LIKE.has(head) && (!parent || parent.head in ENGINE_OF),
    });
  };
  for (; i < n; i++) {
    const c = before[i]!;
    if (c === "/" && before[i + 1] === "/") {
      const e = before.indexOf("\n", i);
      if (e < 0) return null;
      i = e - 1;
    } else if (c === "/" && before[i + 1] === "*") {
      const e = before.indexOf("*/", i + 2);
      if (e < 0) return null;
      i = e + 1;
    } else if (c === "'" && before.startsWith("'''", i)) {
      const e = before.indexOf("'''", i + 3);
      if (e < 0) return null;
      i = e + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < n && before[j] !== c && before[j] !== "\n") j += before[j] === "\\" && c === "'" ? 2 : 1;
      if (j >= n) return null; // the cursor is inside the string
      i = before[j] === c ? j : j - 1; // an unterminated string ends at its line
    } else if (c === "{" && bracket === 0 && paren === 0) {
      openBlock();
      stmtStart = i + 1;
    } else if (c === "}" && bracket === 0 && paren === 0) {
      frames.pop();
      stmtStart = i + 1;
    } else if (c === "[") {
      bracket++;
      if (bracket === 1) settingStart = i + 1;
    } else if (c === "]") {
      bracket = Math.max(0, bracket - 1);
    } else if (c === "(") {
      paren++;
    } else if (c === ")") {
      paren = Math.max(0, paren - 1);
    } else if ((c === "," || c === ";" || c === "\n") && paren === 0) {
      if (bracket === 0) stmtStart = i + 1;
      else if (c === ",") settingStart = i + 1;
    }
  }
  return {
    frames,
    stmt: before.slice(stmtStart),
    setting: bracket > 0 ? before.slice(settingStart) : null,
    paren,
  };
}

const lc = (s: string) => s.toLowerCase();
const matches = (label: string, prefix: string) => lc(label).startsWith(lc(prefix));

function opts(labels: string[], type: Option["type"], prefix: string, detail?: string): Option[] {
  const out: Option[] = [];
  for (const label of labels) if (matches(label, prefix)) out.push({ label, type, detail });
  return out;
}

const localName = (t: Table) => (t.schema ? `${t.schema}.${t.name}` : t.name);

/** The schema's tables, without inline embedded documents (they are not addressed by name). */
const named = (t: Table) => t.owner === null;

/** Finds the table a dotted path points at; `db` is the database the path is written in. */
export function findTable(schema: Schema, path: string, db?: string): Table | null {
  const exact = schema.tables.find((t) => t.id === path);
  if (exact) return exact;
  if (db) {
    const inDb = schema.tables.find((t) => t.id === `${db}.${path}`);
    if (inDb) return inDb;
  }
  const byName = schema.tables.filter((t) => named(t) && (t.name === path || localName(t) === path));
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1 && db) {
    const here = byName.filter((t) => schema.databases[t.database]?.name === db);
    if (here.length === 1) return here[0]!;
  }
  return null;
}

/** Table a path with an optional trailing column points at (`main.users.id` and `main.users` both give `main.users`). */
export function findTableOfPath(schema: Schema, path: string, db?: string): Table | null {
  let p = path;
  while (p) {
    const t = findTable(schema, p, db);
    if (t) return t;
    const dot = p.lastIndexOf(".");
    if (dot < 0) break;
    p = p.slice(0, dot);
  }
  return null;
}

function pathOptions(schema: Schema | null, token: string, db: string | undefined): Completions {
  const dot = token.lastIndexOf(".");
  const last = dot < 0 ? token : token.slice(dot + 1);
  const result = (options: Option[]): Completions => ({ replace: last.length, options, word: true });
  if (!schema) return result([]);
  if (dot < 0) {
    const counts = new Map<string, number>();
    for (const t of schema.tables) if (named(t)) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
    const out: Option[] = [];
    for (const d of schema.databases) if (matches(d.name, last)) out.push({ label: d.name, type: "namespace", detail: d.engine });
    for (const t of schema.tables) {
      if (!named(t)) continue;
      const label = (counts.get(t.name) ?? 0) > 1 ? t.id : t.name;
      // A qualified label replaces the whole token, which is fine because the token has no dot yet.
      if (matches(label, last) || matches(t.name, last)) out.push({ label, type: "class", detail: t.id });
    }
    return result(out);
  }
  const prefix = token.slice(0, dot);
  const table = findTable(schema, prefix, db);
  if (table) {
    return result(table.columns.filter((c) => matches(c.name, last)).map((c) => ({ label: c.name, type: "property", detail: c.ty.text })));
  }
  const parts = prefix.split(".");
  const dbIndex = schema.databases.findIndex((d) => d.name === parts[0]);
  if (dbIndex < 0) return result([]);
  const schemaName = parts[1];
  const out: Option[] = [];
  const seen = new Set<string>();
  for (const t of schema.tables) {
    if (!named(t) || t.database !== dbIndex) continue;
    if (schemaName !== undefined) {
      if (t.schema === schemaName && matches(t.name, last)) out.push({ label: t.name, type: "class", detail: t.id });
    } else if (t.schema !== null) {
      if (!seen.has(t.schema) && matches(t.schema, last)) {
        seen.add(t.schema);
        out.push({ label: t.schema, type: "namespace" });
      }
    } else if (matches(t.name, last)) out.push({ label: t.name, type: "class", detail: t.id });
  }
  return result(out);
}

function settingKeys(scan: Scan, engine: Engine): string[] {
  const frame = scan.frames[scan.frames.length - 1];
  const head = lc(words(scan.stmt)[0] ?? "");
  if (frame?.tableLike && !["indexes", "note", "as"].includes(head)) return COLUMN_SETTINGS[engine];
  if (TABLE_LIKE.has(head)) return TABLE_SETTINGS(engine, head);
  if (frame?.head === "indexes") return INDEX_SETTINGS;
  if (head === "ref" || frame?.head === "ref") return REF_SETTINGS;
  if (head === "group" || head === "diagram") return GROUP_SETTINGS;
  return ["note"];
}

/** Completions at the end of `before`. `explicit` is true for Ctrl-Space. Returns null when there is nothing to offer. */
export function completeSchema(before: string, schema: Schema | null, explicit = false): Completions | null {
  const s = scan(before);
  if (!s) return null;
  const dbFrame = s.frames.find((f) => f.head in ENGINE_OF);
  const engine: Engine | null = dbFrame ? (ENGINE_OF[dbFrame.head] ?? null) : null;
  const dbName = dbFrame?.name.replace(/^"|"$/g, "");
  const frame = s.frames[s.frames.length - 1];

  const finish = (c: Completions | null): Completions | null => {
    if (!c || c.options.length === 0) return null;
    if (!explicit && c.replace === 0 && !/(?:[.\[]|[:<>-]\s)$/.test(before)) return null;
    return c;
  };

  // Inside [ ... ]
  if (s.setting !== null) {
    const seg = s.setting.replace(/^\s+/, "");
    const colon = seg.indexOf(":");
    if (colon >= 0) {
      const key = lc(seg.slice(0, colon).trim());
      const value = seg.slice(colon + 1);
      if (key === "ref" || key === "from" || key === "to") {
        const op = key === "ref" ? /^\s*(<>|[<>-])\s*/.exec(value) : null;
        const rest = op ? value.slice(op[0].length) : value;
        if (key === "ref" && !op) return finish({ replace: 0, options: REF_OPERATORS.map((label) => ({ label, type: "keyword" })), word: false });
        const token = /[\p{L}\p{N}_$."]*$/u.exec(rest)?.[0] ?? "";
        return finish(pathOptions(schema, token, dbName));
      }
      return null;
    }
    if (!engine) return finish({ replace: seg.length, options: opts(["note", "color"], "property", seg), word: false });
    return finish({ replace: seg.length, options: opts(settingKeys(s, engine), "property", seg), word: false });
  }

  // Inside ( ... ): ClickHouse nested types.
  if (s.paren > 0) {
    if (engine === "clickhouse" && frame?.tableLike) {
      const word = /[\p{L}\p{N}_$]*$/u.exec(before)?.[0] ?? "";
      return finish({ replace: word.length, options: opts(TYPES.clickhouse, "type", word), word: true });
    }
    return null;
  }

  const stmt = s.stmt.replace(/^\s+/, "");
  const first = FIRST_WORD.exec(stmt);
  const head = lc(first?.[1] ?? "");

  // The first word of a statement.
  if (!/\s/.test(stmt)) {
    if (!frame) return finish({ replace: stmt.length, options: opts(TOP_KEYWORDS, "keyword", stmt), word: true });
    if (frame.head === "ref" || frame.head === "group" || frame.head === "diagram") {
      return finish(pathOptions(schema, /[\p{L}\p{N}_$."]*$/u.exec(stmt)?.[0] ?? "", dbName));
    }
    if (frame.tableLike) return finish({ replace: stmt.length, options: opts(TABLE_MEMBERS, "keyword", stmt), word: true });
    if (engine && frame === dbFrame) return finish({ replace: stmt.length, options: opts(DB_MEMBERS[engine], "keyword", stmt), word: false });
    return null;
  }

  // `ref ...` anywhere, or the body of `ref { }`, `group { }` and `diagram { }`.
  if (head === "ref" || frame?.head === "ref" || frame?.head === "group" || frame?.head === "diagram") {
    const token = /[\p{L}\p{N}_$."]*$/u.exec(before)?.[0] ?? "";
    return finish(pathOptions(schema, token, dbName));
  }

  // A column: its type follows the name.
  if (frame?.tableLike && engine && first && !TABLE_MEMBERS.includes(head)) {
    const rest = stmt.slice(first[0].length).replace(/^\s+/, "");
    if (!/^[\p{L}\p{N}_$ ]*$/u.test(rest)) return null;
    const extra: Option[] = [];
    if (schema) {
      const dbIndex = schema.databases.findIndex((d) => d.name === dbName);
      for (const e of schema.enums) {
        if (e.id.startsWith(`${dbName}.`) && matches(e.name, rest)) extra.push({ label: e.name, type: "enum", detail: "enum" });
      }
      for (const tb of schema.tables) {
        if (tb.kind === "embed" && tb.owner === null && tb.database === dbIndex && matches(tb.name, rest)) {
          extra.push({ label: tb.name, type: "class", detail: "embed" });
        }
      }
    }
    return finish({ replace: rest.length, options: [...opts(TYPES[engine], "type", rest), ...extra], word: false });
  }
  return null;
}
