//! ClickHouse DDL.
//!
//! Order of the output: the database, tables, dictionaries, views. ClickHouse has no foreign keys, so relationships
//! only appear as comments. Nullability is part of the type in ClickHouse (`Nullable(String)`), so types are written
//! as they are in the schema and `not null` changes nothing.

use std::collections::HashSet;

use super::{name_part, one_line, option_text, query_text, unique_name};
use crate::model::*;

const KEYWORDS: &[&str] = &[
    "alias",
    "all",
    "and",
    "any",
    "array",
    "as",
    "asc",
    "between",
    "by",
    "case",
    "codec",
    "comment",
    "create",
    "cross",
    "database",
    "default",
    "desc",
    "distinct",
    "drop",
    "else",
    "end",
    "engine",
    "exists",
    "final",
    "format",
    "from",
    "full",
    "granularity",
    "group",
    "having",
    "ilike",
    "in",
    "index",
    "inner",
    "insert",
    "interval",
    "is",
    "join",
    "key",
    "left",
    "like",
    "limit",
    "materialized",
    "not",
    "null",
    "offset",
    "on",
    "or",
    "order",
    "outer",
    "partition",
    "prewhere",
    "primary",
    "right",
    "sample",
    "select",
    "settings",
    "table",
    "then",
    "ttl",
    "type",
    "union",
    "using",
    "values",
    "when",
    "where",
    "with",
];

/// An identifier, quoted with backticks when it is not a plain word or could be read as a keyword.
pub(super) fn ident(name: &str) -> String {
    let plain = name.bytes().next().is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && !KEYWORDS.contains(&name.to_ascii_lowercase().as_str());
    if plain { name.to_string() } else { format!("`{}`", name.replace('\\', "\\\\").replace('`', "\\`")) }
}

/// A string literal with ClickHouse escapes.
pub(super) fn string(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

fn qualified(schema: &Schema, t: &Table) -> String {
    format!("{}.{}", ident(&schema.databases[t.database].name), ident(&t.name))
}

fn literal(v: &Value) -> String {
    match v {
        Value::Str(s) => string(s),
        Value::Null => "NULL".into(),
        other => other.text(),
    }
}

/// `ON CLUSTER x` from the table's `cluster` setting, else the database's.
fn on_cluster(schema: &Schema, t: &Table) -> String {
    let setting =
        t.option("cluster").or_else(|| schema.databases[t.database].options.iter().find(|o| o.key == "cluster"));
    setting.map(|o| format!(" ON CLUSTER {}", cluster_name(&o.value))).unwrap_or_default()
}

fn cluster_name(v: &Value) -> String {
    match v {
        Value::Str(s) => string(s),
        other => other.text(),
    }
}

/// An engine written as a bare name gets `()`.
fn engine_text(v: &Value) -> String {
    let t = v.text();
    if t.contains('(') { t } else { format!("{t}()") }
}

fn column_line(c: &Column, dictionary: bool) -> String {
    let mut sql = format!("{} {}", ident(&c.name), c.ty.text);
    if let Some(v) = &c.default {
        sql.push_str(&format!(" DEFAULT {}", literal(v)));
    }
    if !dictionary {
        for (key, word) in [("materialized", "MATERIALIZED"), ("alias", "ALIAS")] {
            if let Some(o) = c.options.iter().find(|o| o.key == key) {
                sql.push_str(&format!(" {word} {}", o.value.text()));
            }
        }
        if let Some(o) = c.options.iter().find(|o| o.key == "ephemeral") {
            match &o.value {
                Value::Flag | Value::Bool(true) => sql.push_str(" EPHEMERAL"),
                v => sql.push_str(&format!(" EPHEMERAL {}", v.text())),
            }
        }
        if let Some(n) = &c.note {
            sql.push_str(&format!(" COMMENT {}", string(n)));
        }
        if let Some(codec) = option_text(&c.options, "codec") {
            if codec.to_ascii_uppercase().starts_with("CODEC(") {
                sql.push_str(&format!(" {codec}"));
            } else {
                sql.push_str(&format!(" CODEC({codec})"));
            }
        }
        if let Some(ttl) = option_text(&c.options, "ttl") {
            sql.push_str(&format!(" TTL {ttl}"));
        }
    }
    sql
}

/// Sorting key columns written as `a` or `(a, b)`.
fn key_list(cols: &[String]) -> String {
    match cols {
        [one] => ident(one),
        many => format!("({})", many.iter().map(|c| ident(c)).collect::<Vec<_>>().join(", ")),
    }
}

fn skip_index(i: &Index, used: &mut HashSet<String>) -> String {
    let parts: Vec<String> =
        i.columns.iter().map(|p| if p.is_expression { p.expr.clone() } else { ident(&p.expr) }).collect();
    let expr = match parts.as_slice() {
        [one] => one.clone(),
        many => format!("({})", many.join(", ")),
    };
    let words: Vec<String> =
        i.columns.iter().map(|p| if p.is_expression { "expr".into() } else { name_part(&p.expr) }).collect();
    let name = unique_name(used, i.name.clone().unwrap_or_else(|| format!("idx_{}", words.join("_"))));
    let kind = i.kind.clone().unwrap_or_else(|| "minmax".into());
    let granularity = option_text(&i.options, "granularity").unwrap_or_else(|| "1".into());
    format!("INDEX {} {expr} TYPE {kind} GRANULARITY {granularity}", ident(&name))
}

/// The engine clauses shared by tables and materialized views without `to`.
fn engine_clauses(t: &Table, default_engine: bool) -> Vec<String> {
    let engine = t.option("engine").map(|o| engine_text(&o.value));
    let engine = engine.or_else(|| default_engine.then(|| "MergeTree()".to_string()));
    let mut out = Vec::new();
    let Some(engine) = engine else { return out };
    let merge_tree = engine.contains("MergeTree");
    out.push(format!("ENGINE = {engine}"));
    if let Some(p) = option_text(&t.options, "partition_by") {
        out.push(format!("PARTITION BY {p}"));
    }
    if let Some(p) = option_text(&t.options, "primary_key") {
        out.push(format!("PRIMARY KEY {p}"));
    }
    match option_text(&t.options, "order_by") {
        Some(o) => out.push(format!("ORDER BY {o}")),
        None if merge_tree => {
            let pk: Vec<String> = t.primary_key().iter().map(|&c| t.columns[c].name.clone()).collect();
            out.push(format!("ORDER BY {}", if pk.is_empty() { "tuple()".to_string() } else { key_list(&pk) }));
        }
        None => {}
    }
    if let Some(s) = option_text(&t.options, "sample_by") {
        out.push(format!("SAMPLE BY {s}"));
    }
    if let Some(ttl) = option_text(&t.options, "ttl") {
        out.push(format!("TTL {ttl}"));
    }
    if let Some(s) = option_text(&t.options, "settings") {
        out.push(format!("SETTINGS {s}"));
    }
    out
}

fn create_table(schema: &Schema, t: &Table) -> String {
    let mut body: Vec<String> =
        t.columns.iter().filter(|c| !c.ty.text.is_empty()).map(|c| column_line(c, false)).collect();
    let mut used = HashSet::new();
    body.extend(t.indexes.iter().filter(|i| !i.pk).map(|i| skip_index(i, &mut used)));
    let mut sql = format!("CREATE TABLE {}{}\n(\n", qualified(schema, t), on_cluster(schema, t));
    sql.push_str(&body.iter().map(|l| format!("  {l}")).collect::<Vec<_>>().join(",\n"));
    sql.push_str("\n)\n");
    let mut clauses = engine_clauses(t, true);
    if let Some(n) = &t.note {
        clauses.push(format!("COMMENT {}", string(n)));
    }
    sql.push_str(&clauses.join("\n"));
    sql.push(';');
    sql
}

fn note_lines(t: &Table) -> String {
    t.note.as_deref().map(|n| format!("-- {}\n", one_line(n))).unwrap_or_default()
}

fn create_dictionary(schema: &Schema, t: &Table) -> String {
    let mut sql = note_lines(t);
    let mut missing = String::new();
    sql.push_str(&format!("CREATE DICTIONARY {}{}\n(\n", qualified(schema, t), on_cluster(schema, t)));
    sql.push_str(
        &t.columns
            .iter()
            .filter(|c| !c.ty.text.is_empty())
            .map(|c| format!("  {}", column_line(c, true)))
            .collect::<Vec<_>>()
            .join(",\n"),
    );
    sql.push_str("\n)");
    let pk: Vec<String> = t.primary_key().iter().map(|&c| t.columns[c].name.clone()).collect();
    if pk.is_empty() {
        missing.push_str("-- Dictionary needs a PRIMARY KEY: mark the key column with `pk`.\n");
    } else {
        sql.push_str(&format!("\nPRIMARY KEY {}", pk.iter().map(|c| ident(c)).collect::<Vec<_>>().join(", ")));
    }
    match option_text(&t.options, "source") {
        Some(s) => sql.push_str(&format!("\nSOURCE({s})")),
        None => missing.push_str("-- Dictionary needs a SOURCE: add a `source` setting.\n"),
    }
    if let Some(l) = option_text(&t.options, "layout") {
        let l = if l.contains('(') { l } else { format!("{}()", l.to_ascii_uppercase()) };
        sql.push_str(&format!("\nLAYOUT({l})"));
    }
    if let Some(l) = option_text(&t.options, "lifetime") {
        let l = if l.to_ascii_uppercase().starts_with("LIFETIME(") { l } else { format!("LIFETIME({l})") };
        sql.push_str(&format!("\n{l}"));
    }
    if let Some(r) = option_text(&t.options, "range") {
        let r = if r.to_ascii_uppercase().starts_with("RANGE(") { r } else { format!("RANGE({r})") };
        sql.push_str(&format!("\n{r}"));
    }
    sql.push(';');
    missing + &sql
}

fn create_view(schema: &Schema, index: usize, t: &Table) -> String {
    let Some(query) = &t.query else {
        return format!("-- {} {} skipped: it has no query (`as: '...'`)", t.kind.keyword(), t.name);
    };
    let mut sql = note_lines(t);
    let query = query_text(query);
    if t.kind == TableKind::View {
        sql.push_str(&format!("CREATE VIEW {}{} AS\n{query};", qualified(schema, t), on_cluster(schema, t)));
        return sql;
    }
    sql.push_str(&format!("CREATE MATERIALIZED VIEW {}{}", qualified(schema, t), on_cluster(schema, t)));
    let target = schema.refs.iter().find(|r| r.kind == RefKind::Lineage && r.from.table == index);
    match target {
        Some(r) => sql.push_str(&format!(" TO {} AS\n{query};", qualified(schema, &schema.tables[r.to.table]))),
        None => {
            for clause in engine_clauses(t, true) {
                sql.push_str(&format!("\n{clause}"));
            }
            if t.option("populate").is_some_and(|o| matches!(o.value, Value::Flag | Value::Bool(true))) {
                sql.push_str("\nPOPULATE");
            }
            sql.push_str(&format!("\nAS\n{query};"));
        }
    }
    sql
}

fn ref_text(schema: &Schema, r: &Ref, arrow: &str) -> String {
    let side = |e: &Endpoint| {
        let t = &schema.tables[e.table];
        let cols: Vec<&str> = e.columns.iter().map(|&c| t.columns[c].name.as_str()).collect();
        match cols.as_slice() {
            [c] => format!("{}.{c}", t.id),
            _ => format!("{}.({})", t.id, cols.join(", ")),
        }
    };
    format!("{} {arrow} {}", side(r.child()), side(r.parent()))
}

pub(super) fn write(schema: &Schema, db: usize, stmts: &mut Vec<String>) {
    let database = &schema.databases[db];
    let cluster =
        database.options.iter().find(|o| o.key == "cluster").map(|o| format!(" ON CLUSTER {}", cluster_name(&o.value)));
    let mut sql = format!("CREATE DATABASE IF NOT EXISTS {}{}", ident(&database.name), cluster.unwrap_or_default());
    if let Some(n) = &database.note {
        sql.push_str(&format!(" COMMENT {}", string(n)));
    }
    stmts.push(sql + ";");

    let tables: Vec<(usize, &Table)> = schema.tables.iter().enumerate().filter(|(_, t)| t.database == db).collect();
    for (_, t) in tables.iter().filter(|(_, t)| t.kind == TableKind::Table) {
        stmts.push(create_table(schema, t));
    }
    for (_, t) in tables.iter().filter(|(_, t)| t.kind == TableKind::Dictionary) {
        stmts.push(create_dictionary(schema, t));
    }
    for (i, t) in tables.iter().filter(|(_, t)| matches!(t.kind, TableKind::View | TableKind::MaterializedView)) {
        stmts.push(create_view(schema, *i, t));
    }

    let mut refs = Vec::new();
    for r in schema.refs.iter().filter(|r| r.kind == RefKind::Reference) {
        if schema.tables[r.child().table].database != db {
            continue;
        }
        if r.from.cardinality == Cardinality::Many && r.to.cardinality == Cardinality::Many {
            refs.push(format!("-- many-to-many ref {}", ref_text(schema, r, "<>")));
        } else if r.cross_database {
            refs.push(format!("-- cross-database ref: {}", ref_text(schema, r, "->")));
        } else {
            refs.push(format!("-- foreign key, not enforced by ClickHouse: {}", ref_text(schema, r, "->")));
        }
    }
    if !refs.is_empty() {
        stmts.push(refs.join("\n"));
    }
}
