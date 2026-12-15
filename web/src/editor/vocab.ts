// Words of the schema language, for highlighting and completion. The type lists mirror crates/core/src/check.rs.

import type { Engine } from "../model";

export const DB_KEYWORDS = ["postgres", "postgresql", "mongodb", "mongo", "clickhouse"] as const;
export const TOP_KEYWORDS = ["project", ...DB_KEYWORDS, "ref", "group", "diagram"];

export const ENGINE_OF: Record<string, Engine> = {
  postgres: "postgres",
  postgresql: "postgres",
  mongodb: "mongodb",
  mongo: "mongodb",
  clickhouse: "clickhouse",
};

/** Statements inside a database block, per engine. */
export const DB_MEMBERS: Record<Engine, string[]> = {
  postgres: ["table", "view", "materialized view", "enum", "ref"],
  mongodb: ["collection", "embed", "view", "enum", "ref"],
  clickhouse: ["table", "view", "materialized view", "dictionary", "ref"],
};

/** Statements inside a table-like block. */
export const TABLE_MEMBERS = ["indexes", "note", "as"];

export const COLUMN_SETTINGS: Record<Engine, string[]> = {
  postgres: ["pk", "primary key", "not null", "null", "unique", "increment", "default", "note", "ref", "check", "required"],
  mongodb: ["pk", "primary key", "not null", "null", "unique", "increment", "default", "note", "ref", "required"],
  clickhouse: ["pk", "primary key", "not null", "null", "unique", "increment", "default", "note", "ref", "codec", "materialized", "alias", "ttl", "ephemeral", "required"],
};

export const TABLE_SETTINGS = (engine: Engine, kind: string): string[] => {
  const common = ["color", "note"];
  if (engine === "clickhouse") {
    if (kind === "materialized") return [...common, "to", "from", "engine", "order_by", "partition_by", "primary_key", "populate", "cluster"];
    if (kind === "view") return [...common, "from", "cluster"];
    if (kind === "dictionary") return [...common, "source", "layout", "lifetime", "range", "cluster"];
    return [...common, "engine", "order_by", "partition_by", "primary_key", "sample_by", "ttl", "settings", "cluster"];
  }
  if (engine === "postgres") return kind === "view" || kind === "materialized" ? [...common, "from"] : [...common, "partition_by", "inherits", "unlogged"];
  if (kind === "view") return [...common, "from", "pipeline"];
  return [...common, "capped", "size", "max", "validation", "timeseries", "expire_after"];
};

export const INDEX_SETTINGS = ["pk", "unique", "name", "type", "note", "where", "sparse", "ttl", "granularity", "include", "using"];
export const REF_SETTINGS = ["delete", "update", "on delete", "on update", "color", "note"];
export const GROUP_SETTINGS = ["color", "note"];
export const REF_OPERATORS = [">", "<", "-", "<>"];

const POSTGRES_TYPES = [
  "smallint", "integer", "int", "int2", "int4", "int8", "bigint", "smallserial", "serial", "serial2", "serial4", "serial8",
  "bigserial", "decimal", "numeric", "real", "float4", "float8", "float", "double precision", "money", "text", "varchar",
  "character varying", "char", "character", "bpchar", "name", "citext", "bytea", "timestamp", "timestamptz",
  "timestamp with time zone", "timestamp without time zone", "date", "time", "timetz", "time with time zone",
  "time without time zone", "interval", "boolean", "bool", "uuid", "json", "jsonb", "xml", "inet", "cidr", "macaddr",
  "macaddr8", "point", "line", "lseg", "box", "path", "polygon", "circle", "bit", "varbit", "bit varying", "tsvector",
  "tsquery", "int4range", "int8range", "numrange", "tsrange", "tstzrange", "daterange", "int4multirange",
  "int8multirange", "nummultirange", "tsmultirange", "tstzmultirange", "datemultirange", "oid", "regclass", "hstore",
  "ltree", "geometry", "geography", "vector", "halfvec", "sparsevec", "pg_lsn", "txid_snapshot", "pg_snapshot",
];

// Mongoose-style casing, as in the examples (the core compares Mongo types case-insensitively).
const MONGO_TYPES = [
  "String", "Number", "Int", "Int32", "Integer", "Long", "Int64", "Double", "Float", "Decimal", "Decimal128",
  "Boolean", "Bool", "Date", "Timestamp", "ObjectId", "Object", "Array", "Mixed", "Any", "Buffer", "BinData", "Binary",
  "Map", "UUID", "Null", "Regex", "JavaScript", "MinKey", "MaxKey",
];

const CLICKHOUSE_TYPES = [
  "UInt8", "UInt16", "UInt32", "UInt64", "UInt128", "UInt256", "Int8", "Int16", "Int32", "Int64", "Int128", "Int256",
  "Float32", "Float64", "BFloat16", "Decimal", "Decimal32", "Decimal64", "Decimal128", "Decimal256", "Bool", "Boolean",
  "String", "FixedString", "UUID", "Date", "Date32", "DateTime", "DateTime64", "Time", "Time64", "Enum", "Enum8",
  "Enum16", "Array", "Tuple", "Map", "Nullable", "LowCardinality", "IPv4", "IPv6", "JSON", "Object", "Nested",
  "AggregateFunction", "SimpleAggregateFunction", "Point", "Ring", "LineString", "MultiLineString", "Polygon",
  "MultiPolygon", "Variant", "Dynamic", "Nothing", "IntervalSecond", "IntervalMinute", "IntervalHour", "IntervalDay",
  "IntervalWeek", "IntervalMonth", "IntervalQuarter", "IntervalYear",
];

export const TYPES: Record<Engine, string[]> = { postgres: POSTGRES_TYPES, mongodb: MONGO_TYPES, clickhouse: CLICKHOUSE_TYPES };

/** Keys that are set inside `[...]` (highlighted as setting names). */
export const SETTING_WORDS = new Set<string>([
  ...Object.values(COLUMN_SETTINGS).flat(),
  ...["engine", "order_by", "partition_by", "primary_key", "sample_by", "settings", "cluster", "to", "from", "populate",
    "source", "layout", "lifetime", "range", "inherits", "unlogged", "capped", "size", "max", "validation", "timeseries",
    "expire_after", "pipeline", "color", "name", "type", "where", "sparse", "granularity", "include", "using", "delete",
    "update", "on", "primary", "key", "not"],
]);
