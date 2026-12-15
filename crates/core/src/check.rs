//! Per-engine checks on the finished model: allowed constructs, known types and settings, duplicate names.

use std::collections::HashMap;

use crate::model::*;
use crate::span::{Diagnostic, Span};

pub fn run(schema: &Schema, diags: &mut Vec<Diagnostic>) {
    duplicates(schema, diags);
    for t in &schema.tables {
        let engine = schema.databases[t.database].engine;
        if !kind_allowed(engine, t.kind) {
            let msg = if t.owner.is_some() {
                format!("embedded documents are only available in mongodb, not in {}", engine.name())
            } else {
                format!("`{}` is not available in a {} database", t.kind.keyword(), engine.name())
            };
            diags.push(Diagnostic::error("not-supported", t.name_span, msg));
        }
        table_options(engine, t, diags);
        for c in &t.columns {
            column(schema, engine, t, c, diags);
        }
        for i in &t.indexes {
            index(engine, t, i, diags);
        }
        if engine == Engine::ClickHouse {
            clickhouse_engine(t, diags);
        }
    }
    for e in &schema.enums {
        let engine = schema.databases[e.database].engine;
        if engine == Engine::ClickHouse {
            diags.push(Diagnostic::error(
                "not-supported",
                e.span,
                "`enum` is not available in a clickhouse database; use the `Enum8('a' = 1, ...)` type",
            ));
        }
    }
}

fn kind_allowed(engine: Engine, kind: TableKind) -> bool {
    use TableKind::*;
    match engine {
        Engine::Postgres => matches!(kind, Table | View | MaterializedView),
        Engine::MongoDb => matches!(kind, Collection | Embed | View),
        Engine::ClickHouse => matches!(kind, Table | View | MaterializedView | Dictionary),
    }
}

fn duplicates(schema: &Schema, diags: &mut Vec<Diagnostic>) {
    fn report<'a>(items: impl Iterator<Item = (&'a str, Span)>, what: &str, diags: &mut Vec<Diagnostic>) {
        let mut seen: HashMap<&str, ()> = HashMap::new();
        for (name, span) in items {
            if seen.insert(name, ()).is_some() {
                diags.push(Diagnostic::error("duplicate", span, format!("{what} `{name}` is defined twice")));
            }
        }
    }
    report(schema.databases.iter().map(|d| (d.name.as_str(), d.name_span)), "database", diags);
    report(schema.tables.iter().map(|t| (t.id.as_str(), t.name_span)), "table", diags);
    report(schema.enums.iter().map(|e| (e.id.as_str(), e.span)), "enum", diags);
    report(schema.groups.iter().map(|g| (g.name.as_str(), g.span)), "group", diags);
    report(schema.diagrams.iter().map(|d| (d.name.as_str(), d.span)), "diagram", diags);
    for t in &schema.tables {
        let mut seen: HashMap<&str, ()> = HashMap::new();
        for c in &t.columns {
            if seen.insert(c.name.as_str(), ()).is_some() {
                diags.push(Diagnostic::error(
                    "duplicate",
                    c.name_span,
                    format!("column `{}` is defined twice in `{}`", c.name, t.id),
                ));
            }
        }
    }
    for e in &schema.enums {
        let mut seen: HashMap<&str, ()> = HashMap::new();
        for v in &e.values {
            if seen.insert(v.name.as_str(), ()).is_some() {
                diags.push(Diagnostic::error(
                    "duplicate",
                    v.span,
                    format!("value `{}` is listed twice in `{}`", v.name, e.id),
                ));
            }
        }
    }
}

fn table_options(engine: Engine, t: &Table, diags: &mut Vec<Diagnostic>) {
    use TableKind::*;
    let known: &[&str] = match (engine, t.kind) {
        (Engine::ClickHouse, Table) => {
            &["engine", "order_by", "partition_by", "primary_key", "sample_by", "ttl", "settings", "cluster"]
        }
        (Engine::ClickHouse, MaterializedView) => {
            &["to", "from", "engine", "order_by", "partition_by", "primary_key", "populate", "cluster"]
        }
        (Engine::ClickHouse, View) => &["from", "cluster"],
        (Engine::ClickHouse, Dictionary) => &["source", "layout", "lifetime", "range", "cluster"],
        (Engine::Postgres, Table) => &["partition_by", "inherits", "unlogged"],
        (Engine::Postgres, View | MaterializedView) => &["from"],
        (Engine::MongoDb, Collection) => &["capped", "size", "max", "validation", "timeseries", "expire_after"],
        (Engine::MongoDb, View) => &["from", "pipeline"],
        _ => &[],
    };
    for o in &t.options {
        if !known.contains(&o.key.as_str()) {
            diags.push(Diagnostic::warning(
                "unknown-setting",
                o.span,
                format!("unknown setting `{}` for a {} {}", o.key, engine.name(), t.kind.keyword()),
            ));
        }
    }
}

fn column(schema: &Schema, engine: Engine, t: &Table, c: &Column, diags: &mut Vec<Diagnostic>) {
    let known: &[&str] = match engine {
        Engine::Postgres => &["check"],
        Engine::ClickHouse => &["codec", "materialized", "alias", "ttl", "ephemeral"],
        Engine::MongoDb => &[],
    };
    for o in &c.options {
        if !known.contains(&o.key.as_str()) {
            diags.push(Diagnostic::warning(
                "unknown-setting",
                o.span,
                format!("unknown column setting `{}` for {}", o.key, engine.name()),
            ));
        }
    }
    if c.ty.name.is_empty() || c.embed.is_some() || c.enum_type.is_some() {
        return;
    }
    check_type(schema, engine, t, &c.ty, diags);
}

fn check_type(schema: &Schema, engine: Engine, t: &Table, ty: &TypeExpr, diags: &mut Vec<Diagnostic>) {
    let name = ty.name.as_str();
    let known = match engine {
        Engine::Postgres => is_postgres_type(name),
        Engine::MongoDb => is_mongo_type(name),
        Engine::ClickHouse => is_clickhouse_type(name),
    };
    // A type defined elsewhere in the schema (enum or embed by full id) is fine.
    // Only searched for unknown types, which are rare, so checking stays linear.
    let defined = || {
        schema.enums.iter().any(|e| e.id == name || (e.database == t.database && e.name == name))
            || schema.tables.iter().any(|x| x.kind == TableKind::Embed && x.id == name)
    };
    if !known && !defined() {
        diags.push(Diagnostic::warning("unknown-type", ty.span, format!("unknown {} type `{name}`", engine.name())));
    }
    if engine == Engine::ClickHouse {
        for arg in &ty.args {
            if let TypeArg::Type(inner) = arg
                && takes_type_args(name)
            {
                check_type(schema, engine, t, inner, diags);
            }
        }
    }
}

fn index(engine: Engine, t: &Table, i: &Index, diags: &mut Vec<Diagnostic>) {
    let known: &[&str] = match engine {
        Engine::Postgres => &["where", "include", "using"],
        Engine::MongoDb => &["sparse", "ttl", "expire_after", "partial"],
        Engine::ClickHouse => &["granularity"],
    };
    for o in &i.options {
        if !known.contains(&o.key.as_str()) {
            diags.push(Diagnostic::warning(
                "unknown-setting",
                o.span,
                format!("unknown index setting `{}` for {}", o.key, engine.name()),
            ));
        }
    }
    for p in &i.columns {
        if !p.is_expression && t.column(&p.expr).is_none() {
            diags.push(Diagnostic::error("unresolved", p.span, format!("table `{}` has no column `{}`", t.id, p.expr)));
        }
        if let Some(order) = &p.order
            && !matches!(order.as_str(), "asc" | "desc" | "text" | "hashed" | "2dsphere" | "2d")
        {
            diags.push(Diagnostic::error("invalid-value", p.span, format!("unknown index order `{order}`")));
        }
    }
}

fn clickhouse_engine(t: &Table, diags: &mut Vec<Diagnostic>) {
    if t.kind != TableKind::Table {
        return;
    }
    let Some(engine) = t.option("engine") else {
        diags.push(Diagnostic::warning("engine", t.name_span, format!("clickhouse table `{}` has no `engine`", t.id)));
        return;
    };
    let name = engine.value.text();
    if name.contains("MergeTree") && t.option("order_by").is_none() && t.option("primary_key").is_none() {
        diags.push(Diagnostic::warning(
            "engine",
            engine.span,
            format!("a {name} table needs `order_by` (use `order_by: tuple()` for no sorting)"),
        ));
    }
}

fn is_postgres_type(name: &str) -> bool {
    const TYPES: &[&str] = &[
        "smallint",
        "integer",
        "int",
        "int2",
        "int4",
        "int8",
        "bigint",
        "smallserial",
        "serial",
        "serial2",
        "serial4",
        "serial8",
        "bigserial",
        "decimal",
        "numeric",
        "real",
        "float4",
        "float8",
        "float",
        "double precision",
        "money",
        "text",
        "varchar",
        "character varying",
        "char",
        "character",
        "bpchar",
        "name",
        "citext",
        "bytea",
        "timestamp",
        "timestamptz",
        "timestamp with time zone",
        "timestamp without time zone",
        "date",
        "time",
        "timetz",
        "time with time zone",
        "time without time zone",
        "interval",
        "boolean",
        "bool",
        "uuid",
        "json",
        "jsonb",
        "xml",
        "inet",
        "cidr",
        "macaddr",
        "macaddr8",
        "point",
        "line",
        "lseg",
        "box",
        "path",
        "polygon",
        "circle",
        "bit",
        "varbit",
        "bit varying",
        "tsvector",
        "tsquery",
        "int4range",
        "int8range",
        "numrange",
        "tsrange",
        "tstzrange",
        "daterange",
        "int4multirange",
        "int8multirange",
        "nummultirange",
        "tsmultirange",
        "tstzmultirange",
        "datemultirange",
        "oid",
        "regclass",
        "hstore",
        "ltree",
        "geometry",
        "geography",
        "vector",
        "halfvec",
        "sparsevec",
        "pg_lsn",
        "txid_snapshot",
        "pg_snapshot",
    ];
    let lower = name.to_ascii_lowercase();
    TYPES.contains(&lower.as_str())
}

fn is_mongo_type(name: &str) -> bool {
    const TYPES: &[&str] = &[
        "string",
        "number",
        "int",
        "int32",
        "integer",
        "long",
        "int64",
        "double",
        "float",
        "decimal",
        "decimal128",
        "boolean",
        "bool",
        "date",
        "timestamp",
        "objectid",
        "object",
        "array",
        "mixed",
        "any",
        "buffer",
        "bindata",
        "binary",
        "map",
        "uuid",
        "null",
        "regex",
        "javascript",
        "minkey",
        "maxkey",
    ];
    let lower = name.to_ascii_lowercase();
    TYPES.contains(&lower.as_str())
}

fn takes_type_args(name: &str) -> bool {
    matches!(
        name,
        "Nullable" | "LowCardinality" | "Array" | "Map" | "Tuple" | "Nested" | "Variant" | "SimpleAggregateFunction"
    )
}

fn is_clickhouse_type(name: &str) -> bool {
    const TYPES: &[&str] = &[
        "UInt8",
        "UInt16",
        "UInt32",
        "UInt64",
        "UInt128",
        "UInt256",
        "Int8",
        "Int16",
        "Int32",
        "Int64",
        "Int128",
        "Int256",
        "Float32",
        "Float64",
        "BFloat16",
        "Decimal",
        "Decimal32",
        "Decimal64",
        "Decimal128",
        "Decimal256",
        "Bool",
        "Boolean",
        "String",
        "FixedString",
        "UUID",
        "Date",
        "Date32",
        "DateTime",
        "DateTime64",
        "Time",
        "Time64",
        "Enum",
        "Enum8",
        "Enum16",
        "Array",
        "Tuple",
        "Map",
        "Nullable",
        "LowCardinality",
        "IPv4",
        "IPv6",
        "JSON",
        "Object",
        "Nested",
        "AggregateFunction",
        "SimpleAggregateFunction",
        "Point",
        "Ring",
        "LineString",
        "MultiLineString",
        "Polygon",
        "MultiPolygon",
        "Variant",
        "Dynamic",
        "Nothing",
        "IntervalSecond",
        "IntervalMinute",
        "IntervalHour",
        "IntervalDay",
        "IntervalWeek",
        "IntervalMonth",
        "IntervalQuarter",
        "IntervalYear",
    ];
    // ClickHouse type names are case-sensitive, but a few common aliases are not.
    TYPES.contains(&name)
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "int" | "integer" | "bigint" | "float" | "double" | "text" | "bool" | "boolean"
        )
}
