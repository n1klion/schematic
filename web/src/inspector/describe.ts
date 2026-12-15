// Plain-language descriptions of relationships. Pure functions of the schema; no UI.

import type { Endpoint, Ref, Schema, Table } from "../model";

/** Table name as written in the schema: schema-qualified when the table has a schema. */
export function tableLabel(t: Table | undefined): string {
  if (!t) return "?";
  return t.schema ? `${t.schema}.${t.name}` : t.name;
}

/** The side holding the foreign key: the "many" side, or `from` of a one-to-one (mirrors `Ref::child` in model.rs). */
export function childOf(ref: Ref): Endpoint {
  return ref.from.cardinality === "one" && ref.to.cardinality === "many" ? ref.to : ref.from;
}

/** The side being pointed at (mirrors `Ref::parent`). */
export function parentOf(ref: Ref): Endpoint {
  return ref.from.cardinality === "one" && ref.to.cardinality === "many" ? ref.from : ref.to;
}

/** The column names of an endpoint: `customer_id`, `(a, b)` for composite columns, "" when there are none. */
export function columnsText(schema: Schema, e: Endpoint): string {
  const t = schema.tables[e.table];
  const cols = e.columns.map((c) => t?.columns[c]?.name ?? "?");
  return cols.length <= 1 ? (cols[0] ?? "") : `(${cols.join(", ")})`;
}

/** `orders.customer_id`, `orders.(a, b)` for composite columns, or just the table name when no columns are involved. */
export function endpointText(schema: Schema, e: Endpoint): string {
  const label = tableLabel(schema.tables[e.table]);
  const cols = columnsText(schema, e);
  return cols ? `${label}.${cols}` : label;
}

/** Cardinality of a reference as `many-to-one`, `one-to-one`, ...; other kinds are named after what they are. */
export function refKind(ref: Ref): string {
  if (ref.kind === "embedding") return ref.to.cardinality === "many" ? "embedded array" : "embedded document";
  if (ref.kind === "lineage") return "lineage";
  return `${ref.from.cardinality}-to-${ref.to.cardinality}`;
}

/** "document" for MongoDB collections and embeds, "row" for everything else; plural with `many`. */
export function unitOf(schema: Schema, ti: number, many = false): string {
  const t = schema.tables[ti];
  const doc = !!t && (t.kind === "collection" || t.kind === "embed" || schema.databases[t.database]?.engine === "mongodb");
  const unit = doc ? "document" : "row";
  return many ? `${unit}s` : unit;
}

/** "a" or "an" before `word` (by its first letter). */
export function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

const DERIVED = new Set(["view", "materialized_view", "dictionary"]);

/**
 * One sentence about a relationship. `columns` appends the linking columns ("Linked by a.x → b.y.") when known.
 *
 * - many-to-one / one-to-many: "Each orders row belongs to one customers row; a customers row can have many orders rows."
 * - one-to-one: "Each users row has at most one profiles row."
 * - many-to-many: "posts rows relate to many tags rows."
 * - embedding: "Each orders document embeds many OrderItem documents in field items."
 * (MongoDB collections and embeds say "document" instead of "row".)
 * - lineage: "daily_views is built from page_views."
 */
export function describeRef(schema: Schema, ref: Ref, columns = true): string {
  const name = (e: Endpoint) => tableLabel(schema.tables[e.table]);
  const link = columns ? linkSentence(schema, ref) : "";
  if (ref.kind === "embedding") {
    const fields = columnsText(schema, ref.from);
    const field = fields ? ` in field ${fields}` : "";
    const verb = ref.optional ? "may embed" : "embeds";
    const many = ref.to.cardinality === "many";
    return `Each ${name(ref.from)} ${unitOf(schema, ref.from.table)} ${verb} ${ref.to.cardinality} ${name(ref.to)} ${unitOf(schema, ref.to.table, many)}${field}.`;
  }
  if (ref.kind === "lineage") {
    const to = schema.tables[ref.to.table];
    const from = schema.tables[ref.from.table];
    if (to && DERIVED.has(to.kind)) return `${name(ref.to)} is built from ${name(ref.from)}.`;
    if (from && DERIVED.has(from.kind)) return `${name(ref.from)} writes into ${name(ref.to)}.`;
    return `${name(ref.to)} is derived from ${name(ref.from)}.`;
  }
  const { from, to } = ref;
  let s: string;
  if (from.cardinality === "one" && to.cardinality === "one") {
    s = `Each ${name(from)} ${unitOf(schema, from.table)} has at most one ${name(to)} ${unitOf(schema, to.table)}.`;
  } else if (from.cardinality === "many" && to.cardinality === "many") {
    s = `${name(from)} ${unitOf(schema, from.table, true)} relate to many ${name(to)} ${unitOf(schema, to.table, true)}.`;
  } else {
    const c = childOf(ref).table;
    const p = parentOf(ref).table;
    const child = name(childOf(ref));
    const parent = name(parentOf(ref));
    s =
      `Each ${child} ${unitOf(schema, c)} ${ref.optional ? "may belong to" : "belongs to"} one ${parent} ${unitOf(schema, p)}; ` +
      `${article(parent)} ${parent} ${unitOf(schema, p)} can have many ${child} ${unitOf(schema, c, true)}.`;
  }
  return link ? `${s} ${link}` : s;
}

/** "Linked by orders.customer_id → customers.id." for references whose columns are known, else "". */
function linkSentence(schema: Schema, ref: Ref): string {
  if (ref.kind !== "reference" || ref.from.columns.length === 0 || ref.to.columns.length === 0) return "";
  return `Linked by ${endpointText(schema, ref.from)} → ${endpointText(schema, ref.to)}.`;
}

/** One relationship as seen from a table: "<before> <other table>", e.g. "belongs to one" + customers. */
export interface RefLine {
  /** Index into `schema.refs`. */
  ref: number;
  before: string;
  /** Row or document noun that follows the related table's name ("row", "rows", "documents"). */
  after: string;
  /** Schema index of the related table. */
  other: number;
  /** The columns involved ("orders.customer_id → customers.id"), or "". */
  via: string;
}

/** The relationships of table `ti` in plain words, in schema order. A self-reference yields two lines. */
export function describeFor(schema: Schema, ti: number): RefLine[] {
  const out: RefLine[] = [];
  schema.refs.forEach((ref, ri) => {
    const via = ref.kind === "reference" && ref.from.columns.length > 0 && ref.to.columns.length > 0
      ? `${endpointText(schema, ref.from)} → ${endpointText(schema, ref.to)}`
      : "";
    const add = (before: string, other: number, many = false) =>
      out.push({ ref: ri, before, other, after: unitOf(schema, other, many), via });
    const { from, to } = ref;
    if (ref.kind === "embedding") {
      if (from.table === ti) add(`embeds ${to.cardinality}`, to.table, to.cardinality === "many");
      if (to.table === ti) add("is embedded in", from.table);
    } else if (ref.kind === "lineage") {
      const target = schema.tables[to.table];
      const built = !!target && DERIVED.has(target.kind);
      const add = (before: string, other: number) => out.push({ ref: ri, before, other, after: "", via });
      if (to.table === ti) add(built ? "is built from" : "is written by", from.table);
      if (from.table === ti) add(built ? "feeds" : "writes into", to.table);
    } else if (from.cardinality === "one" && to.cardinality === "one") {
      if (from.table === ti) add("has at most one", to.table);
      if (to.table === ti) add("has at most one", from.table);
    } else if (from.cardinality === "many" && to.cardinality === "many") {
      if (from.table === ti) add("relates to many", to.table, true);
      if (to.table === ti) add("relates to many", from.table, true);
    } else {
      const child = childOf(ref).table;
      const parent = parentOf(ref).table;
      if (child === ti) add(ref.optional ? "may belong to one" : "belongs to one", parent);
      if (parent === ti) add("has many", child, true);
    }
  });
  return out;
}
