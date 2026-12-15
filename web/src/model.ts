// TypeScript view of the core model (crates/core/src/model.rs), as produced by `Document.modelJson()`.

export type Engine = "postgres" | "mongodb" | "clickhouse";
export type TableKind = "table" | "collection" | "embed" | "view" | "materialized_view" | "dictionary";
export type RefKind = "reference" | "embedding" | "lineage";
export type Cardinality = "one" | "many";
export type Style = "left_to_right" | "pipeline" | "compact";

export interface Span {
  start: number;
  end: number;
}

export interface Diagnostic {
  severity: "error" | "warning";
  code: string;
  message: string;
  span: Span;
  line: number;
  col: number;
}

export interface Value {
  kind: "flag" | "str" | "num" | "bool" | "null" | "expr" | "color" | "name" | "list" | "raw";
  value?: unknown;
}

export interface Opt {
  key: string;
  value: Value;
}

export interface TypeExpr {
  text: string;
  name: string;
  array_dims: number;
}

export interface Column {
  name: string;
  ty: TypeExpr;
  pk: boolean;
  not_null: boolean;
  unique: boolean;
  increment: boolean;
  default: Value | null;
  note: string | null;
  fk: boolean;
  embed: number | null;
  enum_type: number | null;
  options: Opt[];
  /** Byte offsets into the source text (absent in hand-made test models). */
  span?: Span;
  name_span?: Span;
}

export interface Index {
  columns: { expr: string; is_expression: boolean; order: string | null }[];
  pk: boolean;
  unique: boolean;
  name: string | null;
  kind: string | null;
  note: string | null;
}

export interface Table {
  id: string;
  database: number;
  kind: TableKind;
  schema: string | null;
  name: string;
  columns: Column[];
  indexes: Index[];
  color: string | null;
  note: string | null;
  query: string | null;
  owner: [number, number] | null;
  options: Opt[];
  span: Span;
  /** The table name (a byte range of the source). */
  name_span?: Span;
}

export interface Endpoint {
  table: number;
  columns: number[];
  cardinality: Cardinality;
}

export interface Ref {
  kind: RefKind;
  name: string | null;
  from: Endpoint;
  to: Endpoint;
  on_delete: string | null;
  on_update: string | null;
  color: string | null;
  note: string | null;
  cross_database: boolean;
  optional: boolean;
}

export interface Database {
  name: string;
  engine: Engine;
  note: string | null;
}

export interface Group {
  name: string;
  color: string | null;
  note: string | null;
  tables: number[];
}

export interface Diagram {
  name: string;
  note: string | null;
  tables: number[];
}

export interface Schema {
  project: { name: string | null; note: string | null } | null;
  databases: Database[];
  tables: Table[];
  refs: Ref[];
  enums: { id: string; name: string; values: { name: string; note: string | null }[] }[];
  groups: Group[];
  diagrams: Diagram[];
  diagnostics: Diagnostic[];
}
