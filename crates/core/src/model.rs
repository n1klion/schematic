//! The schema model: what a `.schm` file means. Built by `lower.rs`, serialized to JSON for the web app and the API.

use crate::span::{Diagnostic, Severity, Span};
use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Schema {
    pub project: Option<Project>,
    pub databases: Vec<Database>,
    /// Every table-like object of every database: tables, collections, embeds (named and inline), views,
    /// materialized views, dictionaries. Other parts of the model point here by index.
    pub tables: Vec<Table>,
    pub refs: Vec<Ref>,
    pub enums: Vec<Enum>,
    pub groups: Vec<Group>,
    pub diagrams: Vec<Diagram>,
    pub diagnostics: Vec<Diagnostic>,
}

impl Schema {
    pub fn has_errors(&self) -> bool {
        self.diagnostics.iter().any(|d| d.severity == Severity::Error)
    }

    pub fn table(&self, id: &str) -> Option<&Table> {
        self.tables.iter().find(|t| t.id == id)
    }

    pub fn table_index(&self, id: &str) -> Option<usize> {
        self.tables.iter().position(|t| t.id == id)
    }

    pub fn database(&self, name: &str) -> Option<&Database> {
        self.databases.iter().find(|d| d.name == name)
    }

    /// `db.table.column` for a column, the id used to anchor comments.
    pub fn column_id(&self, table: usize, column: usize) -> String {
        format!("{}.{}", self.tables[table].id, self.tables[table].columns[column].name)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Project {
    pub name: Option<String>,
    pub note: Option<String>,
    pub options: Vec<Opt>,
    pub span: Span,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Postgres,
    MongoDb,
    ClickHouse,
}

impl Engine {
    pub fn from_keyword(kw: &str) -> Option<Engine> {
        match kw.to_ascii_lowercase().as_str() {
            "postgres" | "postgresql" => Some(Engine::Postgres),
            "mongodb" | "mongo" => Some(Engine::MongoDb),
            "clickhouse" => Some(Engine::ClickHouse),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Engine::Postgres => "postgres",
            Engine::MongoDb => "mongodb",
            Engine::ClickHouse => "clickhouse",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Database {
    pub name: String,
    pub engine: Engine,
    pub note: Option<String>,
    pub options: Vec<Opt>,
    pub span: Span,
    pub name_span: Span,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TableKind {
    Table,
    Collection,
    /// An embedded document type (MongoDB), named or inline.
    Embed,
    View,
    MaterializedView,
    Dictionary,
}

impl TableKind {
    pub fn keyword(self) -> &'static str {
        match self {
            TableKind::Table => "table",
            TableKind::Collection => "collection",
            TableKind::Embed => "embed",
            TableKind::View => "view",
            TableKind::MaterializedView => "materialized view",
            TableKind::Dictionary => "dictionary",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Table {
    /// `db.name`, `db.schema.name`, or `db.collection.field` for an inline embed. Layouts and comments are keyed by it.
    pub id: String,
    pub database: usize,
    pub kind: TableKind,
    /// PostgreSQL schema (`billing` in `billing.invoices`); `None` means `public`.
    pub schema: Option<String>,
    /// The name inside the database: `invoices`, or `orders.shipping` for an inline embed.
    pub name: String,
    pub columns: Vec<Column>,
    pub indexes: Vec<Index>,
    pub color: Option<String>,
    pub note: Option<String>,
    /// `as:` of a view.
    pub query: Option<String>,
    /// For an inline embed: the table and column it is written in.
    pub owner: Option<(usize, usize)>,
    /// Engine-specific settings (`engine`, `order_by`, `to`, ...) and unknown ones.
    pub options: Vec<Opt>,
    pub span: Span,
    pub name_span: Span,
}

impl Table {
    /// The name with its PostgreSQL schema: `billing.invoices`.
    pub fn local_name(&self) -> String {
        match &self.schema {
            Some(s) => format!("{s}.{}", self.name),
            None => self.name.clone(),
        }
    }

    pub fn column(&self, name: &str) -> Option<usize> {
        self.columns.iter().position(|c| c.name == name)
    }

    pub fn option(&self, key: &str) -> Option<&Opt> {
        self.options.iter().find(|o| o.key == key)
    }

    pub fn primary_key(&self) -> Vec<usize> {
        let cols: Vec<usize> = (0..self.columns.len()).filter(|&i| self.columns[i].pk).collect();
        if !cols.is_empty() {
            return cols;
        }
        self.indexes
            .iter()
            .find(|i| i.pk)
            .map(|i| {
                i.columns.iter().filter_map(|p| if p.is_expression { None } else { self.column(&p.expr) }).collect()
            })
            .unwrap_or_default()
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Column {
    pub name: String,
    pub ty: TypeExpr,
    pub pk: bool,
    pub not_null: bool,
    pub unique: bool,
    pub increment: bool,
    pub default: Option<Value>,
    pub note: Option<String>,
    /// Set when any relationship uses this column as its foreign key.
    pub fk: bool,
    /// The embedded document this field holds (MongoDB).
    pub embed: Option<usize>,
    /// The enum this column's type names.
    pub enum_type: Option<usize>,
    /// Engine-specific settings (`check`, `codec`, ...) and unknown ones.
    pub options: Vec<Opt>,
    pub span: Span,
    pub name_span: Span,
}

impl Column {
    pub fn nullable(&self) -> bool {
        !self.not_null && !self.pk
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TypeExpr {
    /// The type as written, with whitespace collapsed: `varchar(255)`, `LowCardinality(Nullable(String))`, `int[]`.
    pub text: String,
    /// The name without arguments and array suffixes: `varchar`, `LowCardinality`, `timestamp with time zone`.
    pub name: String,
    pub args: Vec<TypeArg>,
    /// Number of `[]` suffixes.
    pub array_dims: u8,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum TypeArg {
    Type(TypeExpr),
    /// A number, string or anything else, as written: `255`, `'UTC'`, `'a' = 1`.
    Literal(String),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Index {
    pub columns: Vec<IndexPart>,
    pub pk: bool,
    pub unique: bool,
    pub name: Option<String>,
    /// `type:` (btree, gin, minmax, ...).
    pub kind: Option<String>,
    pub note: Option<String>,
    pub options: Vec<Opt>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct IndexPart {
    /// A column name, or the expression text when `is_expression`.
    pub expr: String,
    pub is_expression: bool,
    /// `asc`, `desc`, `text`, `hashed`, `2dsphere`.
    pub order: Option<String>,
    pub span: Span,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefKind {
    /// A foreign key written with `ref`.
    Reference,
    /// A field holding an embedded document: `from` is the field, `to` the embed.
    Embedding,
    /// Data flow of a view: `from` is the source, `to` the view (or the view and its `to:` target).
    Lineage,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Cardinality {
    One,
    Many,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Endpoint {
    pub table: usize,
    /// Empty when the relationship attaches to the table itself (embed side of an embedding, lineage).
    pub columns: Vec<usize>,
    pub cardinality: Cardinality,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Ref {
    pub kind: RefKind,
    pub name: Option<String>,
    pub from: Endpoint,
    pub to: Endpoint,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
    pub color: Option<String>,
    pub note: Option<String>,
    /// The two tables are in different databases.
    pub cross_database: bool,
    /// The foreign key columns are nullable, so a row doesn't need a match.
    pub optional: bool,
    pub span: Span,
}

impl Ref {
    /// The side holding the foreign key (the "many" side, or the left side of a one-to-one).
    pub fn child(&self) -> &Endpoint {
        if self.from.cardinality == Cardinality::One && self.to.cardinality == Cardinality::Many {
            &self.to
        } else {
            &self.from
        }
    }

    /// The side being pointed at.
    pub fn parent(&self) -> &Endpoint {
        if self.from.cardinality == Cardinality::One && self.to.cardinality == Cardinality::Many {
            &self.from
        } else {
            &self.to
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Enum {
    /// `db.name`.
    pub id: String,
    pub database: usize,
    pub name: String,
    pub values: Vec<EnumValue>,
    pub note: Option<String>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct EnumValue {
    pub name: String,
    pub note: Option<String>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Group {
    pub name: String,
    pub color: Option<String>,
    pub note: Option<String>,
    pub tables: Vec<usize>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Diagram {
    pub name: String,
    pub note: Option<String>,
    pub tables: Vec<usize>,
    pub span: Span,
}

/// A setting kept as data: engine options, unknown settings.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Opt {
    /// Lower-case key with words joined by `_`: `order_by`, `on_delete`.
    pub key: String,
    pub value: Value,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum Value {
    /// A setting without `:`.
    Flag,
    Str(String),
    Num(String),
    Bool(bool),
    Null,
    Expr(String),
    Color(String),
    /// A name or path: `MergeTree`, `events.page_views`, `cascade`.
    Name(String),
    /// `(a, b)`: a list of values.
    List(Vec<Value>),
    /// Anything else, as written: `no action`, `toYYYYMM(ts)`.
    Raw(String),
}

impl Value {
    /// The value as plain text, for display and for SQL generation.
    pub fn text(&self) -> String {
        match self {
            Value::Flag => "true".into(),
            Value::Str(s) | Value::Num(s) | Value::Expr(s) | Value::Color(s) | Value::Name(s) | Value::Raw(s) => {
                s.clone()
            }
            Value::Bool(b) => b.to_string(),
            Value::Null => "null".into(),
            Value::List(items) => format!("({})", items.iter().map(Value::text).collect::<Vec<_>>().join(", ")),
        }
    }
}
