//! TypeScript Mongoose schemas, ported from the mongogram exporter: one schema per collection and embedded document
//! type, no models, so the file only needs `mongoose` to compile. Embedded types come first; every schema comes after
//! the embedded types it uses.

use std::collections::{HashMap, HashSet};

use super::{one_line, option_text};
use crate::model::*;

/// Mongoose types by lower-cased schema type; JS globals where Mongoose accepts them.
fn mongoose_type(ty: &str) -> Option<&'static str> {
    Some(match ty.to_ascii_lowercase().as_str() {
        "string" => "String",
        "number" => "Number",
        "boolean" | "bool" => "Boolean",
        "date" | "timestamp" => "Date",
        "buffer" | "bindata" | "binary" => "Buffer",
        "array" => "Array",
        "map" => "Map",
        "objectid" => "Schema.Types.ObjectId",
        "mixed" | "object" | "any" => "Schema.Types.Mixed",
        "decimal" | "decimal128" => "Schema.Types.Decimal128",
        "uuid" => "Schema.Types.UUID",
        "long" | "int64" | "bigint" => "Schema.Types.BigInt",
        "double" | "float" => "Schema.Types.Double",
        "int" | "integer" | "int32" => "Schema.Types.Int32",
        _ => return None,
    })
}

const RESERVED: &[&str] = &[
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "function",
    "if",
    "import",
    "in",
    "instanceof",
    "new",
    "null",
    "return",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
    "yield",
    "let",
    "static",
    "implements",
    "interface",
    "package",
    "private",
    "protected",
    "public",
    "await",
    "arguments",
    "eval",
    "undefined",
    "mongoose",
    "Schema",
    "model",
    "InferSchemaType",
];

/// `Schema.reserved` in Mongoose: allowed as field names, but they shadow document methods.
const RESERVED_PATHS: &[&str] = &[
    "validate",
    "toObject",
    "save",
    "remove",
    "populated",
    "isNew",
    "isModified",
    "init",
    "get",
    "errors",
    "collection",
    "removeListener",
    "listeners",
    "emit",
    "prototype",
    "on",
    "schema",
    "db",
];

fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

/// A single-quoted JS string.
pub(super) fn quoted(s: &str) -> String {
    let mut out = String::from("'");
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('\'');
    out
}

fn key(s: &str) -> String {
    if is_identifier(s) { s.to_string() } else { quoted(s) }
}

fn js_value(v: &Value) -> String {
    match v {
        Value::Str(s) | Value::Color(s) => quoted(s),
        Value::Null => "null".into(),
        Value::Flag => "true".into(),
        Value::List(items) => format!("[{}]", items.iter().map(js_value).collect::<Vec<_>>().join(", ")),
        other => other.text(),
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// `orders.shipping` becomes `ordersShipping`.
fn camel(name: &str) -> String {
    let mut parts = name.split('.');
    let mut out = parts.next().unwrap_or_default().to_string();
    for p in parts {
        out.push_str(&capitalize(p));
    }
    out
}

struct Gen<'a> {
    schema: &'a Schema,
    var: HashMap<usize, String>,
    used: HashSet<String>,
    /// (table, column) of embedding fields that would close a cycle; they fall back to Mixed.
    cyclic: HashSet<(usize, usize)>,
    /// (table, column) to the relationships the column is the foreign key of.
    refs: HashMap<(usize, usize), Vec<&'a Ref>>,
}

pub(super) fn write(schema: &Schema, selected: &[usize]) -> Vec<String> {
    let mut g = Gen { schema, var: HashMap::new(), used: HashSet::new(), cyclic: HashSet::new(), refs: HashMap::new() };
    for r in schema.refs.iter().filter(|r| r.kind == RefKind::Reference) {
        if r.from.cardinality == Cardinality::Many && r.to.cardinality == Cardinality::Many {
            continue;
        }
        let child = r.child();
        for &c in &child.columns {
            g.refs.entry((child.table, c)).or_default().push(r);
        }
    }
    let in_scope: Vec<usize> = (0..schema.tables.len())
        .filter(|&i| {
            let t = &schema.tables[i];
            selected.contains(&t.database)
                && matches!(t.kind, TableKind::Collection | TableKind::Embed | TableKind::View)
        })
        .collect();
    let order = g.ordered(&in_scope);
    for &t in &order {
        let base = camel(&schema.tables[t].name);
        let name = g.identifier(&format!("{base}Schema"));
        g.var.insert(t, name);
    }

    let mut blocks = Vec::new();
    if order.is_empty() {
        return blocks;
    }
    blocks.push("import { Schema, type InferSchemaType } from 'mongoose';".to_string());
    for &t in &order {
        blocks.push(g.schema_block(t));
    }
    let mut names: HashSet<String> = ["Schema", "InferSchemaType"].iter().map(|s| s.to_string()).collect();
    let mut types = Vec::new();
    for &t in &order {
        if g.skipped_view(t) {
            continue;
        }
        let base = capitalize(&camel(&schema.tables[t].name));
        let base: String =
            base.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '$' { c } else { '_' }).collect();
        let base = if base.starts_with(|c: char| c.is_ascii_digit()) { format!("_{base}") } else { base };
        let mut name = base.clone();
        let mut n = 2;
        while !names.insert(name.clone()) {
            name = format!("{base}{n}");
            n += 1;
        }
        types.push(format!("export type {name} = InferSchemaType<typeof {}>;", g.var[&t]));
    }
    if !types.is_empty() {
        blocks.push(types.join("\n"));
    }
    blocks
}

impl<'a> Gen<'a> {
    fn identifier(&mut self, base: &str) -> String {
        let mut s: String =
            base.chars().map(|c| if c.is_alphanumeric() || c == '_' || c == '$' { c } else { '_' }).collect();
        if s.is_empty() || s.starts_with(|c: char| c.is_ascii_digit()) {
            s.insert(0, '_');
        }
        if RESERVED.contains(&s.as_str()) {
            s.push('_');
        }
        let mut candidate = s.clone();
        let mut n = 2;
        while !self.used.insert(candidate.clone()) {
            candidate = format!("{s}{n}");
            n += 1;
        }
        candidate
    }

    /// Embedded types first (they read as building blocks), then the rest; each after the embedded types it uses.
    fn ordered(&mut self, in_scope: &[usize]) -> Vec<usize> {
        fn visit(g: &mut Gen, t: usize, state: &mut HashMap<usize, bool>, result: &mut Vec<usize>) {
            if state.contains_key(&t) {
                return;
            }
            state.insert(t, false);
            for (ci, c) in g.schema.tables[t].columns.iter().enumerate() {
                let Some(e) = c.embed else { continue };
                if state.get(&e) == Some(&false) {
                    g.cyclic.insert((t, ci));
                    continue;
                }
                visit(g, e, state, result);
            }
            state.insert(t, true);
            result.push(t);
        }
        let mut result = Vec::new();
        let mut state = HashMap::new();
        for &t in in_scope.iter().filter(|&&t| self.schema.tables[t].kind == TableKind::Embed) {
            visit(self, t, &mut state, &mut result);
        }
        for &t in in_scope {
            visit(self, t, &mut state, &mut result);
        }
        result
    }

    /// The collection a MongoDB view reads from.
    fn view_source(&self, t: usize) -> Option<&'a Table> {
        let r = self.schema.refs.iter().find(|r| r.kind == RefKind::Lineage && r.to.table == t)?;
        Some(&self.schema.tables[r.from.table])
    }

    fn skipped_view(&self, t: usize) -> bool {
        self.schema.tables[t].kind == TableKind::View && self.view_source(t).is_none()
    }

    fn schema_block(&self, ti: usize) -> String {
        let t = &self.schema.tables[ti];
        let var = &self.var[&ti];
        if self.skipped_view(ti) {
            return format!("// View {} skipped: it has no source collection (`from: ...`).", t.name);
        }
        let mut out = String::new();
        if let Some(note) = t.note.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
            out.push_str("/**\n");
            for line in note.lines() {
                let safe = line.replace("*/", "*\\/");
                out.push_str(&if safe.is_empty() { " *\n".to_string() } else { format!(" * {safe}\n") });
            }
            out.push_str(" */\n");
        }
        out.push_str(&format!("export const {var} = new Schema({{\n"));
        let mut seen = HashSet::new();
        for (ci, c) in t.columns.iter().enumerate() {
            if c.ty.text.is_empty() {
                continue;
            }
            if !seen.insert(c.name.as_str()) {
                out.push_str(&format!("  // {}: skipped, the field appears twice in {}.\n", key(&c.name), t.name));
                continue;
            }
            // Mongoose adds an ObjectId _id to every document; declaring it would stop that.
            if c.name == "_id"
                && c.ty.name.eq_ignore_ascii_case("objectid")
                && c.ty.array_dims == 0
                && c.embed.is_none()
            {
                continue;
            }
            out.push_str(&self.field(ti, ci));
            out.push('\n');
        }
        let mut options = Vec::new();
        if t.kind == TableKind::Embed && !t.columns.iter().any(|c| c.name == "_id") {
            options.push("_id: false".to_string());
        }
        if t.kind != TableKind::Embed {
            options.push(format!("collection: {}", quoted(&t.name)));
        }
        options.extend(self.extra_options(ti));
        if options.is_empty() {
            out.push_str("});");
        } else {
            out.push_str(&format!("}}, {{ {} }});", options.join(", ")));
        }
        for i in t.indexes.iter().filter(|i| !i.pk) {
            out.push('\n');
            out.push_str(&index(var, i));
        }
        out
    }

    /// Schema options from collection and view settings.
    fn extra_options(&self, ti: usize) -> Vec<String> {
        let t = &self.schema.tables[ti];
        let mut out = Vec::new();
        match t.kind {
            TableKind::Collection => {
                let size = option_text(&t.options, "size");
                let max = option_text(&t.options, "max");
                match (&size, t.option("capped").map(|o| &o.value)) {
                    (Some(size), Some(_) | None) => {
                        let max = max.map(|m| format!(", max: {m}")).unwrap_or_default();
                        out.push(format!("capped: {{ size: {size}{max} }}"));
                    }
                    (None, Some(Value::Num(n))) => out.push(format!("capped: {n}")),
                    _ => {}
                }
                if let Some(ts) = t.option("timeseries") {
                    let text = ts.value.text();
                    if text.trim_start().starts_with('{') {
                        out.push(format!("timeseries: {text}"));
                    } else {
                        out.push(format!("timeseries: {{ timeField: {} }}", quoted(&text)));
                    }
                    if let Some(s) = option_text(&t.options, "expire_after") {
                        out.push(format!("expireAfterSeconds: {s}"));
                    }
                }
            }
            TableKind::View => {
                if let Some(source) = self.view_source(ti) {
                    out.push(format!("viewOn: {}", quoted(&source.name)));
                    out.push(format!(
                        "pipeline: {}",
                        option_text(&t.options, "pipeline").unwrap_or_else(|| "[]".into())
                    ));
                }
            }
            _ => {}
        }
        out
    }

    fn field(&self, ti: usize, ci: usize) -> String {
        let schema = self.schema;
        let t = &schema.tables[ti];
        let c = &t.columns[ci];
        let mut notes: Vec<String> = Vec::new();
        let mut ty = match c.embed {
            Some(e) if !self.cyclic.contains(&(ti, ci)) && self.var.contains_key(&e) => self.var[&e].clone(),
            Some(e) => {
                notes.push(format!("embeds {} recursively", schema.tables[e].name));
                "Schema.Types.Mixed".to_string()
            }
            None if c.enum_type.is_some() => "String".to_string(),
            None => match mongoose_type(&c.ty.name) {
                Some(known) => known.to_string(),
                None => {
                    notes.push(format!("type {} is not known to Mongoose", c.ty.text));
                    "Schema.Types.Mixed".to_string()
                }
            },
        };
        for _ in 0..c.ty.array_dims {
            ty = format!("[{ty}]");
        }
        let mut parts = vec![format!("type: {ty}")];
        if c.not_null || c.pk {
            parts.push("required: true".into());
        }
        if c.unique || (c.pk && c.name != "_id") {
            parts.push("unique: true".into());
            if c.pk && !c.unique {
                notes.push("primary key".into());
            }
        }
        if let Some(d) = &c.default {
            parts.push(format!("default: {}", js_value(d)));
        }
        if let Some(e) = c.enum_type {
            let values: Vec<String> = schema.enums[e].values.iter().map(|v| quoted(&v.name)).collect();
            parts.push(format!("enum: [{}]", values.join(", ")));
        }
        let mut first_ref = true;
        for r in self.refs.get(&(ti, ci)).into_iter().flatten() {
            let target = &schema.tables[r.parent().table];
            let to_cols: Vec<&str> = r.parent().columns.iter().map(|&k| target.columns[k].name.as_str()).collect();
            if r.child().columns.len() > 1 {
                notes.push(format!("part of a composite reference to {}.({})", target.id, to_cols.join(", ")));
            } else if target.kind == TableKind::Embed {
                notes.push(format!("references embedded type {}", target.name));
            } else if target.kind != TableKind::Collection
                || schema.databases[target.database].engine != Engine::MongoDb
            {
                notes.push(format!("references {}.{}", target.id, to_cols.join(", ")));
            } else if !first_ref {
                notes.push(format!("also references {}", target.name));
            } else {
                first_ref = false;
                parts.push(format!("ref: {}", quoted(&target.name)));
                if let [k] = to_cols.as_slice()
                    && *k != "_id"
                {
                    notes.push(format!("matches {}.{k}, not _id", target.name));
                }
            }
        }
        if RESERVED_PATHS.contains(&c.name.as_str()) {
            notes.push(format!("{} is reserved by Mongoose and shadows a document method", c.name));
        }
        if let Some(n) = c.note.as_deref().map(one_line).filter(|n| !n.is_empty()) {
            notes.insert(0, n);
        }
        let line = format!("  {}: {{ {} }},", key(&c.name), parts.join(", "));
        if notes.is_empty() { line } else { format!("{line} // {}", notes.join("; ")) }
    }
}

fn index(var: &str, i: &Index) -> String {
    if i.columns.iter().any(|p| p.is_expression) {
        return format!(
            "// Index on an expression skipped: Mongoose indexes take field names ({}).",
            one_line(&i.columns.iter().map(|p| p.expr.clone()).collect::<Vec<_>>().join(", "))
        );
    }
    let fields: Vec<String> = i
        .columns
        .iter()
        .map(|p| {
            let dir = match p.order.as_deref() {
                Some("desc") => "-1".to_string(),
                Some("text" | "hashed" | "2dsphere" | "2d") => quoted(p.order.as_deref().unwrap()),
                _ => "1".to_string(),
            };
            format!("{}: {dir}", key(&p.expr))
        })
        .collect();
    let mut opts = Vec::new();
    if i.unique {
        opts.push("unique: true".to_string());
    }
    if let Some(n) = i.name.as_deref().filter(|n| !n.is_empty()) {
        opts.push(format!("name: {}", quoted(n)));
    }
    if i.options.iter().any(|o| o.key == "sparse" && matches!(o.value, Value::Flag | Value::Bool(true))) {
        opts.push("sparse: true".to_string());
    }
    if let Some(ttl) = option_text(&i.options, "ttl").or_else(|| option_text(&i.options, "expire_after")) {
        opts.push(format!("expireAfterSeconds: {ttl}"));
    }
    if let Some(p) = option_text(&i.options, "partial").or_else(|| option_text(&i.options, "where")) {
        opts.push(format!("partialFilterExpression: {p}"));
    }
    let opts = if opts.is_empty() { String::new() } else { format!(", {{ {} }}", opts.join(", ")) };
    let note = i.note.as_deref().map(|n| format!(" // {}", one_line(n))).unwrap_or_default();
    format!("{var}.index({{ {} }}{opts});{note}", fields.join(", "))
}
