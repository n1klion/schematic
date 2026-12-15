//! Export of the model: SQL DDL for PostgreSQL and ClickHouse databases, Mongoose schemas for MongoDB ones.
//!
//! Both exporters work on whatever the model contains, also when the schema has errors (the output then says so in
//! its header), and are deterministic: tables, enums and indexes come out in source order.
//!
//! ```
//! let schema = schematic_core::parse("postgres main { table users { id bigserial [pk] } }");
//! let sql = schematic_core::export::export_sql(&schema, None).unwrap();
//! assert!(sql.contains("CREATE TABLE users (\n  id bigserial PRIMARY KEY\n);"));
//! ```

mod clickhouse;
mod mongoose;
mod postgres;

use std::fmt;

use crate::model::*;
use crate::span::Severity;

/// The export formats, with their names as used by the CLI and the API.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    /// DDL for `postgres` and `clickhouse` databases.
    Sql,
    /// TypeScript Mongoose schemas for `mongodb` databases.
    Mongoose,
}

impl Format {
    pub fn from_name(name: &str) -> Option<Format> {
        match name {
            "sql" => Some(Format::Sql),
            "mongoose" => Some(Format::Mongoose),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Format::Sql => "sql",
            Format::Mongoose => "mongoose",
        }
    }

    /// The file extension of the output, without the dot: `sql` or `models.ts`.
    pub fn extension(self) -> &'static str {
        match self {
            Format::Sql => "sql",
            Format::Mongoose => "models.ts",
        }
    }

    /// The MIME type of the output.
    pub fn content_type(self) -> &'static str {
        match self {
            Format::Sql => "application/sql; charset=utf-8",
            Format::Mongoose => "text/plain; charset=utf-8",
        }
    }

    fn accepts(self, engine: Engine) -> bool {
        match self {
            Format::Sql => matches!(engine, Engine::Postgres | Engine::ClickHouse),
            Format::Mongoose => engine == Engine::MongoDb,
        }
    }
}

/// Why an export could not run at all (as opposed to problems in the schema, which never stop it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExportError {
    /// `db` names no database; `known` lists the databases of the schema.
    UnknownDatabase { name: String, known: Vec<String> },
    /// The database exists but its engine cannot be exported in this format.
    WrongEngine { database: String, engine: Engine, format: Format },
}

impl fmt::Display for ExportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ExportError::UnknownDatabase { name, known } if known.is_empty() => {
                write!(f, "no database `{name}`: the schema has no databases")
            }
            ExportError::UnknownDatabase { name, known } => {
                write!(f, "no database `{name}`; databases: {}", known.join(", "))
            }
            ExportError::WrongEngine { database, engine, format } => {
                let hint = match format {
                    Format::Sql => "the sql export is for postgres and clickhouse databases; use the mongoose format",
                    Format::Mongoose => "the mongoose export is for mongodb databases; use the sql format",
                };
                write!(f, "database `{database}` is a {} database: {hint}", engine.name())
            }
        }
    }
}

impl std::error::Error for ExportError {}

/// Exports in a format.
pub fn export(schema: &Schema, format: Format, db: Option<&str>) -> Result<String, ExportError> {
    match format {
        Format::Sql => export_sql(schema, db),
        Format::Mongoose => export_mongoose(schema, db),
    }
}

/// DDL for the PostgreSQL and ClickHouse databases of the schema, or for the one database `db`.
/// MongoDB databases are skipped with a comment (an explicit MongoDB `db` is an error).
pub fn export_sql(schema: &Schema, db: Option<&str>) -> Result<String, ExportError> {
    let (selected, skipped) = select(schema, db, Format::Sql)?;
    let mut out = Output::new("--", schema, &selected);
    for &d in &skipped {
        let d = &schema.databases[d];
        out.comment(format!(
            "Skipped {} database `{}`: not a SQL database (use `--format mongoose`).",
            d.engine.name(),
            d.name
        ));
    }
    let many = selected.len() > 1;
    for &d in &selected {
        let mut stmts = Vec::new();
        match schema.databases[d].engine {
            Engine::Postgres => postgres::write(schema, d, &mut stmts),
            Engine::ClickHouse => clickhouse::write(schema, d, &mut stmts),
            Engine::MongoDb => unreachable!("selected for sql"),
        }
        if many {
            let db = &schema.databases[d];
            out.section(format!("{} database `{}`", db.engine.name(), db.name));
        }
        out.statements(stmts);
    }
    Ok(out.finish())
}

/// TypeScript Mongoose schemas for the MongoDB databases of the schema, or for the one database `db`.
/// PostgreSQL and ClickHouse databases are skipped with a comment (an explicit one is an error).
pub fn export_mongoose(schema: &Schema, db: Option<&str>) -> Result<String, ExportError> {
    let (selected, skipped) = select(schema, db, Format::Mongoose)?;
    let mut out = Output::new("//", schema, &selected);
    out.comment("Notes are kept as comments.".to_string());
    for &d in &skipped {
        let d = &schema.databases[d];
        out.comment(format!(
            "Skipped {} database `{}`: not a MongoDB database (use `--format sql`).",
            d.engine.name(),
            d.name
        ));
    }
    out.statements(mongoose::write(schema, &selected));
    Ok(out.finish())
}

/// The databases to export and the ones skipped.
fn select(schema: &Schema, db: Option<&str>, format: Format) -> Result<(Vec<usize>, Vec<usize>), ExportError> {
    if let Some(name) = db {
        let Some(i) = schema.databases.iter().position(|d| d.name == name) else {
            return Err(ExportError::UnknownDatabase {
                name: name.to_string(),
                known: schema.databases.iter().map(|d| d.name.clone()).collect(),
            });
        };
        let engine = schema.databases[i].engine;
        if !format.accepts(engine) {
            return Err(ExportError::WrongEngine { database: name.to_string(), engine, format });
        }
        return Ok((vec![i], Vec::new()));
    }
    let (selected, skipped) = (0..schema.databases.len()).partition(|&i| format.accepts(schema.databases[i].engine));
    Ok((selected, skipped))
}

/// Header comment, notes and statements of one output file.
struct Output {
    marker: &'static str,
    lines: Vec<String>,
    body: Vec<String>,
}

impl Output {
    fn new(marker: &'static str, schema: &Schema, selected: &[usize]) -> Output {
        let names: Vec<&str> = if selected.is_empty() {
            schema.databases.iter().map(|d| d.name.as_str()).collect()
        } else {
            selected.iter().map(|&d| schema.databases[d].name.as_str()).collect()
        };
        let mut out = Output { marker, lines: Vec::new(), body: Vec::new() };
        out.comment(format!("Generated by Schematic from {}", names.join(", ")));
        let errors = schema.diagnostics.iter().filter(|d| d.severity == Severity::Error).count();
        if errors > 0 {
            let s = if errors == 1 { "" } else { "s" };
            out.comment(format!("WARNING: the schema has {errors} error{s}; what could not be read is left out."));
        }
        out
    }

    fn comment(&mut self, text: String) {
        self.lines.push(format!("{} {text}", self.marker));
    }

    fn section(&mut self, text: String) {
        self.body.push(format!("{} ---- {text} ----", self.marker));
    }

    fn statements(&mut self, stmts: Vec<String>) {
        self.body.extend(stmts);
    }

    fn finish(self) -> String {
        let mut out = self.lines.join("\n");
        out.push('\n');
        for s in self.body {
            out.push('\n');
            out.push_str(&s);
            out.push('\n');
        }
        out
    }
}

// ---- helpers shared by the exporters ---------------------------------------------------------------------------

/// One line of text that is safe after `--` or `//`.
fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The value of a table option as text, if present.
fn option_text(options: &[Opt], key: &str) -> Option<String> {
    options.iter().find(|o| o.key == key).map(|o| o.value.text())
}

/// A flag option: present without a value, or `true`.
fn option_flag(options: &[Opt], key: &str) -> bool {
    options.iter().any(|o| o.key == key && matches!(o.value, Value::Flag | Value::Bool(true)))
}

/// A view query without surrounding blanks and a trailing semicolon.
fn query_text(q: &str) -> String {
    q.trim().trim_end_matches(';').trim_end().to_string()
}

/// `_`-joined lower-case words of names, for generated constraint and index names.
fn name_part(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    out.trim_matches('_').to_string()
}

/// Makes `base` unique among `used` by adding `_2`, `_3`, ... and records it.
fn unique_name(used: &mut std::collections::HashSet<String>, base: String) -> String {
    let mut name = base.clone();
    let mut n = 2;
    while !used.insert(name.clone()) {
        name = format!("{base}_{n}");
        n += 1;
    }
    name
}

#[cfg(test)]
mod tests;
