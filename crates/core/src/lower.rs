//! Lowering: gives the generic syntax tree its meaning. Names are only collected here; they are resolved in
//! `resolve.rs` once every table is known, so the order of declarations never matters.

use crate::model::*;
use crate::span::{Diagnostic, Span};
use crate::syntax::{Op, Segment, SegmentKind, Setting, Settings, Stmt, Term, TermKind};

/// A path as written, kept until resolution.
#[derive(Clone, Debug)]
pub(crate) struct PathRef {
    pub segs: Vec<Seg>,
    pub span: Span,
}

#[derive(Clone, Debug)]
pub(crate) enum Seg {
    Name(String),
    Star,
    Columns(Vec<(String, Span)>),
}

impl PathRef {
    pub fn text(&self) -> String {
        self.segs
            .iter()
            .map(|s| match s {
                Seg::Name(n) if needs_quotes(n) => format!("\"{n}\""),
                Seg::Name(n) => n.clone(),
                Seg::Star => "*".into(),
                Seg::Columns(c) => format!("({})", c.iter().map(|x| x.0.as_str()).collect::<Vec<_>>().join(", ")),
            })
            .collect::<Vec<_>>()
            .join(".")
    }
}

fn needs_quotes(name: &str) -> bool {
    name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80)
}

pub(crate) struct PendingRef {
    /// The database the statement is written in, for relative paths.
    pub ctx: Option<usize>,
    pub name: Option<String>,
    /// For an inline ref, the column it is written on; otherwise the left path.
    pub left: RefSide,
    pub op: Op,
    pub right: PathRef,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
    pub color: Option<String>,
    pub note: Option<String>,
    pub span: Span,
}

pub(crate) enum RefSide {
    Column(usize, usize),
    Path(PathRef),
}

pub(crate) struct PendingMembers {
    pub target: MemberTarget,
    pub ctx: Option<usize>,
    pub paths: Vec<PathRef>,
}

#[derive(Clone, Copy)]
pub(crate) enum MemberTarget {
    Group(usize),
    Diagram(usize),
}

/// `from:` / `to:` of a view, resolved into lineage relationships.
pub(crate) struct PendingLineage {
    pub table: usize,
    pub sources: Vec<PathRef>,
    pub target: Option<PathRef>,
}

pub(crate) struct Lowerer<'a> {
    pub src: &'a str,
    pub schema: Schema,
    pub diags: Vec<Diagnostic>,
    pub refs: Vec<PendingRef>,
    pub members: Vec<PendingMembers>,
    pub lineage: Vec<PendingLineage>,
}

/// `key: value` written as a statement, like `note: '...'`.
fn as_property(stmt: &Stmt) -> Option<(&str, &[Term])> {
    match stmt.terms.as_slice() {
        [key, colon, rest @ ..] if colon.kind == TermKind::Colon => key.as_keyword().map(|k| (k, rest)),
        _ => None,
    }
}

/// Normalized setting key: `Order By` → `order_by`.
pub(crate) fn norm_key(key: &str) -> String {
    key.split_whitespace().map(str::to_ascii_lowercase).collect::<Vec<_>>().join("_")
}

fn path_of(segs: &[Segment], span: Span) -> PathRef {
    let segs = segs
        .iter()
        .map(|s| match &s.kind {
            SegmentKind::Name { text, .. } => Seg::Name(text.clone()),
            SegmentKind::Star => Seg::Star,
            SegmentKind::Columns(c) => Seg::Columns(c.clone()),
        })
        .collect();
    PathRef { segs, span }
}

fn terms_span(terms: &[Term]) -> Span {
    terms.first().map_or(Span::default(), |f| f.span.to(terms.last().unwrap().span))
}

/// Collapses whitespace runs to single spaces.
fn squash(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl<'a> Lowerer<'a> {
    pub fn new(src: &'a str, diags: Vec<Diagnostic>) -> Self {
        Lowerer { src, schema: Schema::default(), diags, refs: Vec::new(), members: Vec::new(), lineage: Vec::new() }
    }

    fn error(&mut self, code: &'static str, span: Span, msg: impl Into<String>) {
        self.diags.push(Diagnostic::error(code, span, msg));
    }

    fn warning(&mut self, code: &'static str, span: Span, msg: impl Into<String>) {
        self.diags.push(Diagnostic::warning(code, span, msg));
    }

    fn text(&self, span: Span) -> &'a str {
        &self.src[span.range()]
    }

    // ---- values -------------------------------------------------------------------------------------------

    pub(crate) fn value(&self, terms: &[Term]) -> Value {
        match terms {
            [] => Value::Flag,
            [t] => match &t.kind {
                TermKind::Str(s) => Value::Str(s.clone()),
                TermKind::Num(n) => Value::Num(n.clone()),
                TermKind::Expr(e) => Value::Expr(e.clone()),
                TermKind::Color(c) => Value::Color(c.clone()),
                TermKind::Path(segs) => {
                    let p = path_of(segs, t.span);
                    match t.as_keyword().map(str::to_ascii_lowercase).as_deref() {
                        Some("true") => Value::Bool(true),
                        Some("false") => Value::Bool(false),
                        Some("null") => Value::Null,
                        _ => Value::Name(p.text()),
                    }
                }
                TermKind::Tuple(items) => Value::List(items.iter().map(|i| self.value(i)).collect()),
                _ => Value::Raw(crate::format::terms(std::slice::from_ref(t), 0)),
            },
            _ => Value::Raw(crate::format::terms(terms, 0)),
        }
    }

    /// A string-like value for `note:`, `name:`, `as:` and similar.
    fn string_value(&mut self, s: &Setting) -> Option<String> {
        self.string_terms(s.value.as_deref().unwrap_or(&[]), s.span, &s.key)
    }

    fn string_terms(&mut self, terms: &[Term], span: Span, key: &str) -> Option<String> {
        match self.value(terms) {
            Value::Str(s) | Value::Expr(s) => Some(s),
            Value::Name(s) | Value::Num(s) => Some(s),
            _ => {
                self.error("invalid-value", span, format!("`{key}` expects a string"));
                None
            }
        }
    }

    fn color_value(&mut self, s: &Setting) -> Option<String> {
        if let Some([Term { kind: TermKind::Color(c), .. }]) = s.value.as_deref() {
            return Some(c.clone());
        }
        self.error("invalid-value", s.span, "`color` expects a color like `#3b82f6`");
        None
    }

    /// `pk`, `unique: false` and the like: a flag with an optional boolean value.
    fn flag(&mut self, s: &Setting) -> bool {
        match s.value.as_deref() {
            None => true,
            Some(v) => match self.value(v) {
                Value::Bool(b) => b,
                _ => {
                    self.error("invalid-value", s.span, format!("`{}` takes no value", s.key));
                    true
                }
            },
        }
    }

    fn opt(&self, s: &Setting) -> Opt {
        Opt { key: norm_key(&s.key), value: self.value(s.value.as_deref().unwrap_or(&[])), span: s.span }
    }

    fn settings_items(settings: &Option<Settings>) -> &[Setting] {
        settings.as_ref().map_or(&[], |s| s.items.as_slice())
    }

    // ---- file and databases -------------------------------------------------------------------------------

    pub fn file(&mut self, stmts: &[Stmt]) {
        for stmt in stmts {
            let Some(first) = stmt.terms.first() else {
                self.error("syntax", stmt.span, "expected a statement");
                continue;
            };
            let kw = first.as_keyword().map(str::to_ascii_lowercase);
            match kw.as_deref() {
                Some("project") => self.project(stmt),
                Some("ref") => self.ref_stmt(stmt, None),
                Some("group") => self.group_or_diagram(stmt, None, true),
                Some("diagram") => self.group_or_diagram(stmt, None, false),
                Some(k) if Engine::from_keyword(k).is_some() => self.database(stmt, Engine::from_keyword(k).unwrap()),
                Some("table" | "collection" | "embed" | "view" | "materialized" | "dictionary" | "enum") => {
                    self.error(
                        "unknown-statement",
                        first.span,
                        format!("`{}` must be inside a database, for example `postgres main {{ ... }}`", kw.unwrap()),
                    );
                }
                _ => {
                    let what = self.text(first.span).to_string();
                    self.error(
                        "unknown-statement",
                        first.span,
                        format!(
                            "unknown statement `{what}`; expected `project`, `postgres`, `mongodb`, `clickhouse`, `ref`, `group` or `diagram`"
                        ),
                    );
                }
            }
        }
    }

    fn project(&mut self, stmt: &Stmt) {
        let name = stmt.terms.get(1).and_then(|t| t.as_name()).map(str::to_string);
        if stmt.terms.len() > 2 || (stmt.terms.len() == 2 && name.is_none()) {
            self.error("syntax", stmt.terms[1].span, "expected the project name");
        }
        let mut project = Project { name, note: None, options: Vec::new(), span: stmt.span };
        for s in Self::settings_items(&stmt.settings) {
            if norm_key(&s.key) == "note" {
                project.note = self.string_value(s);
            } else {
                project.options.push(self.opt(s));
            }
        }
        for inner in stmt.body.iter().flat_map(|b| &b.stmts) {
            match as_property(inner) {
                Some((key, value)) => {
                    let key = norm_key(key);
                    if key == "note" {
                        project.note = self.string_terms(value, inner.span, "note");
                    } else {
                        project.options.push(Opt { key, value: self.value(value), span: inner.span });
                    }
                }
                None => self.error("unknown-statement", inner.span, "expected `key: value` inside `project`"),
            }
        }
        if self.schema.project.is_some() {
            self.error("duplicate", stmt.terms[0].span, "only one `project` is allowed");
        } else {
            self.schema.project = Some(project);
        }
    }

    fn database(&mut self, stmt: &Stmt, engine: Engine) {
        let kw = &stmt.terms[0];
        let Some(name_term) = stmt.terms.get(1) else {
            self.error(
                "syntax",
                kw.span,
                format!("expected a database name, for example `{} main {{ ... }}`", self.text(kw.span)),
            );
            return;
        };
        let Some(name) = name_term.as_name() else {
            self.error("syntax", name_term.span, "a database name is a single name");
            return;
        };
        if let Some(extra) = stmt.terms.get(2) {
            self.error("syntax", extra.span, "unexpected text after the database name");
        }
        let mut db = Database {
            name: name.to_string(),
            engine,
            note: None,
            options: Vec::new(),
            span: stmt.span,
            name_span: name_term.span,
        };
        for s in Self::settings_items(&stmt.settings) {
            if norm_key(&s.key) == "note" {
                db.note = self.string_value(s);
            } else {
                db.options.push(self.opt(s));
            }
        }
        let index = self.schema.databases.len();
        self.schema.databases.push(db);
        let Some(body) = &stmt.body else {
            self.error("syntax", stmt.span, "expected `{` with the database contents");
            return;
        };
        for inner in &body.stmts {
            self.database_member(inner, index);
        }
    }

    fn database_member(&mut self, stmt: &Stmt, db: usize) {
        if stmt.terms.first().is_some_and(|t| t.is_keyword("ref")) {
            return self.ref_stmt(stmt, Some(db));
        }
        if let Some((key, value)) = as_property(stmt) {
            if norm_key(key) == "note" {
                let note = self.string_terms(value, stmt.span, "note");
                self.schema.databases[db].note = note;
            } else {
                self.error("unknown-statement", stmt.terms[0].span, format!("unknown property `{key}` in a database"));
            }
            return;
        }
        let Some(first) = stmt.terms.first() else {
            self.error("syntax", stmt.span, "expected a statement");
            return;
        };
        let kw = first.as_keyword().map(str::to_ascii_lowercase);
        let (kind, name_at) = match kw.as_deref() {
            Some("table") => (TableKind::Table, 1),
            Some("collection") => (TableKind::Collection, 1),
            Some("embed") => (TableKind::Embed, 1),
            Some("view") => (TableKind::View, 1),
            Some("dictionary") => (TableKind::Dictionary, 1),
            Some("materialized") if stmt.terms.get(1).is_some_and(|t| t.is_keyword("view")) => {
                (TableKind::MaterializedView, 2)
            }
            Some("enum") => return self.enum_stmt(stmt, db),
            Some("ref") => return self.ref_stmt(stmt, Some(db)),
            Some("group") => return self.group_or_diagram(stmt, Some(db), true),
            Some("diagram") => return self.group_or_diagram(stmt, Some(db), false),
            _ => {
                let what = self.text(first.span).to_string();
                let engine = self.schema.databases[db].engine;
                self.error(
                    "unknown-statement",
                    first.span,
                    format!(
                        "unknown statement `{what}` in a {} database; expected {}",
                        engine.name(),
                        member_keywords(engine)
                    ),
                );
                return;
            }
        };
        self.table_stmt(stmt, db, kind, name_at);
    }

    // ---- tables --------------------------------------------------------------------------------------------

    fn table_stmt(&mut self, stmt: &Stmt, db: usize, kind: TableKind, name_at: usize) {
        let kw_span = terms_span(&stmt.terms[..name_at]);
        let Some(name_term) = stmt.terms.get(name_at) else {
            self.error("syntax", kw_span, format!("expected a name after `{}`", kind.keyword()));
            return;
        };
        let TermKind::Path(segs) = &name_term.kind else {
            self.error("syntax", name_term.span, format!("expected a name after `{}`", kind.keyword()));
            return;
        };
        let names: Option<Vec<&str>> = segs.iter().map(Segment::name).collect();
        let engine = self.schema.databases[db].engine;
        let (schema, name) = match names.as_deref() {
            Some([name]) => (None, name.to_string()),
            Some([schema, name]) if engine == Engine::Postgres => {
                ((*schema != "public").then(|| schema.to_string()), name.to_string())
            }
            _ => {
                let msg = if engine == Engine::Postgres {
                    "expected a name or `schema.name`"
                } else {
                    "expected a single name (quote names with dots: \"a.b\")"
                };
                self.error("syntax", name_term.span, msg);
                return;
            }
        };
        if let Some(extra) = stmt.terms.get(name_at + 1) {
            self.error("syntax", extra.span.to(stmt.terms.last().unwrap().span), "unexpected text after the name");
        }
        let db_name = self.schema.databases[db].name.clone();
        let local = match &schema {
            Some(s) => format!("{s}.{name}"),
            None => name.clone(),
        };
        let index = self.schema.tables.len();
        let mut table = Table {
            id: format!("{db_name}.{local}"),
            database: db,
            kind,
            schema,
            name,
            columns: Vec::new(),
            indexes: Vec::new(),
            color: None,
            note: None,
            query: None,
            owner: None,
            options: Vec::new(),
            span: stmt.span,
            name_span: name_term.span,
        };
        let mut lineage = PendingLineage { table: index, sources: Vec::new(), target: None };
        for s in Self::settings_items(&stmt.settings) {
            match norm_key(&s.key).as_str() {
                "color" | "headercolor" => table.color = self.color_value(s),
                "note" => table.note = self.string_value(s),
                key @ ("from" | "to") if matches!(kind, TableKind::View | TableKind::MaterializedView) => {
                    let paths = self.paths_value(s);
                    if key == "from" {
                        lineage.sources.extend(paths);
                    } else if paths.len() == 1 {
                        lineage.target = paths.into_iter().next();
                    } else {
                        self.error("invalid-value", s.span, "`to` expects one table");
                    }
                    table.options.push(self.opt(s));
                }
                _ => table.options.push(self.opt(s)),
            }
        }
        if !lineage.sources.is_empty() || lineage.target.is_some() {
            self.lineage.push(lineage);
        }
        self.schema.tables.push(table);
        if let Some(body) = &stmt.body {
            self.table_body(&body.stmts, index);
        }
    }

    /// `from: a.b` or `from: (a.b, c.d)`.
    fn paths_value(&mut self, s: &Setting) -> Vec<PathRef> {
        let terms = s.value.as_deref().unwrap_or(&[]);
        let items: Vec<&[Term]> = match terms {
            [Term { kind: TermKind::Tuple(items), .. }] => items.iter().map(Vec::as_slice).collect(),
            _ => vec![terms],
        };
        let mut out = Vec::new();
        for item in items {
            match item {
                [Term { kind: TermKind::Path(segs), span }] => out.push(path_of(segs, *span)),
                _ => self.error("invalid-value", s.span, format!("`{}` expects a table name or `(a, b)`", s.key)),
            }
        }
        out
    }

    fn table_body(&mut self, stmts: &[Stmt], table: usize) {
        for stmt in stmts {
            if let Some((key, value)) = as_property(stmt) {
                match norm_key(key).as_str() {
                    "note" => {
                        let note = self.string_terms(value, stmt.span, "note");
                        self.schema.tables[table].note = note;
                    }
                    "as" => {
                        let q = self.string_terms(value, stmt.span, "as");
                        self.schema.tables[table].query = q;
                    }
                    _ => {
                        let key = key.to_string();
                        self.error(
                            "unknown-statement",
                            stmt.terms[0].span,
                            format!("unknown property `{key}:`; a column is written `name type [settings]`"),
                        );
                    }
                }
                continue;
            }
            if let (true, Some(body)) = (stmt.terms.len() == 1 && stmt.terms[0].is_keyword("indexes"), &stmt.body) {
                for inner in &body.stmts {
                    if let Some(index) = self.index(inner) {
                        self.schema.tables[table].indexes.push(index);
                    }
                }
                continue;
            }
            self.column(stmt, table);
        }
    }

    fn column(&mut self, stmt: &Stmt, table: usize) {
        let Some(name_term) = stmt.terms.first() else {
            self.error("syntax", stmt.span, "expected a column name");
            return;
        };
        let Some(name) = name_term.as_name() else {
            self.error("syntax", name_term.span, "expected a column name (quote unusual names: \"my col\")");
            return;
        };
        let type_terms = &stmt.terms[1..];
        let ty = if type_terms.is_empty() {
            None
        } else {
            match self.type_expr(type_terms) {
                Some(t) => Some(t),
                None => return,
            }
        };
        let is_object = ty.as_ref().is_some_and(|t| t.name.eq_ignore_ascii_case("object") && t.args.is_empty());
        if let (Some(body), true) = (&stmt.body, ty.is_some() && !is_object) {
            self.error("syntax", body.span, "only fields of type `object` or `object[]` can have a body");
        }
        let ty = match ty {
            Some(t) => t,
            None if stmt.body.is_some() => TypeExpr {
                text: "object".into(),
                name: "object".into(),
                args: Vec::new(),
                array_dims: 0,
                span: name_term.span,
            },
            None => {
                self.error("missing-type", name_term.span, format!("column `{name}` has no type"));
                TypeExpr {
                    text: String::new(),
                    name: String::new(),
                    args: Vec::new(),
                    array_dims: 0,
                    span: name_term.span,
                }
            }
        };
        let col_index = self.schema.tables[table].columns.len();
        let mut col = Column {
            name: name.to_string(),
            ty,
            pk: false,
            not_null: false,
            unique: false,
            increment: false,
            default: None,
            note: None,
            fk: false,
            embed: None,
            enum_type: None,
            options: Vec::new(),
            span: stmt.span,
            name_span: name_term.span,
        };
        for s in Self::settings_items(&stmt.settings) {
            match norm_key(&s.key).as_str() {
                "pk" | "primary_key" => col.pk = self.flag(s),
                "not_null" | "required" => col.not_null = self.flag(s),
                "null" => col.not_null = !self.flag(s),
                "unique" => col.unique = self.flag(s),
                "increment" | "autoincrement" | "auto_increment" => col.increment = self.flag(s),
                "default" => col.default = Some(self.value(s.value.as_deref().unwrap_or(&[]))),
                "note" => col.note = self.string_value(s),
                "ref" => self.inline_ref(s, table, col_index),
                _ => col.options.push(self.opt(s)),
            }
        }
        self.schema.tables[table].columns.push(col);
        if let Some(body) = &stmt.body {
            self.inline_embed(table, col_index, &body.stmts);
        }
    }

    fn inline_embed(&mut self, owner: usize, column: usize, stmts: &[Stmt]) {
        let parent = &self.schema.tables[owner];
        let field = &parent.columns[column];
        let embed = Table {
            id: format!("{}.{}", parent.id, field.name),
            database: parent.database,
            kind: TableKind::Embed,
            schema: None,
            name: format!("{}.{}", parent.local_name(), field.name),
            columns: Vec::new(),
            indexes: Vec::new(),
            color: None,
            note: None,
            query: None,
            owner: Some((owner, column)),
            options: Vec::new(),
            span: field.span,
            name_span: field.name_span,
        };
        let index = self.schema.tables.len();
        self.schema.tables.push(embed);
        self.schema.tables[owner].columns[column].embed = Some(index);
        self.table_body(stmts, index);
    }

    fn type_expr(&mut self, terms: &[Term]) -> Option<TypeExpr> {
        let span = terms_span(terms);
        let mut words = Vec::new();
        let mut args = Vec::new();
        let mut array_dims = 0u8;
        // `email varchar not null`: settings written without brackets.
        if let Some(pos) = terms.iter().skip(1).position(|t| {
            t.as_keyword().is_some_and(|k| {
                matches!(k.to_ascii_lowercase().as_str(), "not" | "null" | "pk" | "unique" | "increment" | "required")
            })
        }) {
            let at = terms[pos + 1].span.to(terms.last().unwrap().span);
            let settings = squash(self.text(at));
            self.error("syntax", at, format!("settings go in brackets: `[{settings}]`"));
            return None;
        }
        for t in terms {
            match &t.kind {
                TermKind::Path(segs) => {
                    let p = path_of(segs, t.span);
                    if array_dims > 0 {
                        self.error("syntax", t.span, "`[]` must come at the end of the type");
                        return None;
                    }
                    words.push(p.text());
                }
                TermKind::Call { name, args: call_args } => {
                    words.push(path_of(name, t.span).text());
                    if args.is_empty() {
                        args = call_args.iter().map(|a| self.type_arg(a)).collect();
                    }
                }
                TermKind::ArraySuffix => array_dims = array_dims.saturating_add(1),
                TermKind::Colon => {
                    self.error("syntax", t.span, "unexpected `:`; settings go in `[...]`, like `[default: 1]`");
                    return None;
                }
                _ => {
                    self.error("syntax", t.span, format!("unexpected `{}` in a type", self.text(t.span)));
                    return None;
                }
            }
        }
        if words.is_empty() {
            self.error("syntax", span, "expected a type name");
            return None;
        }
        Some(TypeExpr { text: crate::format::terms(terms, 0), name: words.join(" "), args, array_dims, span })
    }

    fn type_arg(&mut self, terms: &[Term]) -> TypeArg {
        let is_type = matches!(terms, [t] if matches!(t.kind, TermKind::Path(_) | TermKind::Call { .. }))
            || matches!(terms, [t, rest @ ..] if matches!(t.kind, TermKind::Path(_) | TermKind::Call {..}) && rest.iter().all(|r| r.kind == TermKind::ArraySuffix));
        if is_type && let Some(t) = self.type_expr(terms) {
            return TypeArg::Type(t);
        }
        TypeArg::Literal(crate::format::terms(terms, 0))
    }

    fn index(&mut self, stmt: &Stmt) -> Option<Index> {
        let mut parts = Vec::new();
        match stmt.terms.as_slice() {
            [] => {
                self.error("syntax", stmt.span, "expected an index column");
                return None;
            }
            [Term { kind: TermKind::Tuple(items), .. }] => {
                for item in items {
                    parts.push(self.index_part(item)?);
                }
            }
            terms => parts.push(self.index_part(terms)?),
        }
        let mut index = Index {
            columns: parts,
            pk: false,
            unique: false,
            name: None,
            kind: None,
            note: None,
            options: Vec::new(),
            span: stmt.span,
        };
        for s in Self::settings_items(&stmt.settings) {
            match norm_key(&s.key).as_str() {
                "pk" | "primary_key" => index.pk = self.flag(s),
                "unique" => index.unique = self.flag(s),
                "name" => index.name = self.string_value(s),
                "type" => index.kind = self.string_value(s),
                "note" => index.note = self.string_value(s),
                _ => index.options.push(self.opt(s)),
            }
        }
        Some(index)
    }

    fn index_part(&mut self, terms: &[Term]) -> Option<IndexPart> {
        let span = terms_span(terms);
        let (expr, is_expression) = match terms.first().map(|t| &t.kind) {
            Some(TermKind::Path(segs)) if segs.len() == 1 && segs[0].name().is_some() => {
                (segs[0].name().unwrap().to_string(), false)
            }
            Some(TermKind::Expr(e)) => (e.clone(), true),
            _ => {
                self.error("syntax", span, "expected a column name or an `expression`");
                return None;
            }
        };
        let order = match &terms[1..] {
            [] => None,
            [t] if t.as_keyword().is_some() => Some(t.as_keyword().unwrap().to_ascii_lowercase()),
            _ => {
                self.error("syntax", terms_span(&terms[1..]), "expected `asc`, `desc`, `text`, `hashed` or `2dsphere`");
                return None;
            }
        };
        Some(IndexPart { expr, is_expression, order, span })
    }

    // ---- enums ---------------------------------------------------------------------------------------------

    fn enum_stmt(&mut self, stmt: &Stmt, db: usize) {
        let Some(name) = stmt.terms.get(1).and_then(Term::as_name) else {
            self.error("syntax", stmt.terms[0].span, "expected an enum name");
            return;
        };
        let mut e = Enum {
            id: format!("{}.{name}", self.schema.databases[db].name),
            database: db,
            name: name.to_string(),
            values: Vec::new(),
            note: None,
            span: stmt.span,
        };
        for s in Self::settings_items(&stmt.settings) {
            if norm_key(&s.key) == "note" {
                e.note = self.string_value(s);
            } else {
                self.warning("unknown-setting", s.key_span, format!("unknown enum setting `{}`", s.key));
            }
        }
        for inner in stmt.body.iter().flat_map(|b| &b.stmts) {
            if let Some((key, value)) = as_property(inner)
                && norm_key(key) == "note"
            {
                e.note = self.string_terms(value, inner.span, "note");
                continue;
            }
            let value = match inner.terms.as_slice() {
                [t] => match &t.kind {
                    TermKind::Str(s) => Some(s.clone()),
                    _ => t.as_name().map(str::to_string),
                },
                _ => None,
            };
            let Some(value) = value else {
                self.error("syntax", inner.span, "expected an enum value");
                continue;
            };
            let mut v = EnumValue { name: value, note: None, span: inner.span };
            for s in Self::settings_items(&inner.settings) {
                if norm_key(&s.key) == "note" {
                    v.note = self.string_value(s);
                } else {
                    self.warning("unknown-setting", s.key_span, format!("unknown enum value setting `{}`", s.key));
                }
            }
            e.values.push(v);
        }
        self.schema.enums.push(e);
    }

    // ---- relationships -------------------------------------------------------------------------------------

    fn inline_ref(&mut self, s: &Setting, table: usize, column: usize) {
        match s.value.as_deref() {
            Some([Term { kind: TermKind::Op(op), .. }, Term { kind: TermKind::Path(segs), span }]) if *op != Op::Eq => {
                self.refs.push(PendingRef {
                    ctx: Some(self.schema.tables[table].database),
                    name: None,
                    left: RefSide::Column(table, column),
                    op: *op,
                    right: path_of(segs, *span),
                    on_delete: None,
                    on_update: None,
                    color: None,
                    note: None,
                    span: s.span,
                });
            }
            _ => self.error("invalid-value", s.span, "expected `ref: > table.column` (or `<`, `-`, `<>`)"),
        }
    }

    fn ref_stmt(&mut self, stmt: &Stmt, ctx: Option<usize>) {
        let terms = &stmt.terms[1..];
        let (name, rest) = match terms {
            [n, c, rest @ ..] if c.kind == TermKind::Colon && n.as_name().is_some() => {
                (n.as_name().map(str::to_string), Some(rest))
            }
            [c, rest @ ..] if c.kind == TermKind::Colon => (None, Some(rest)),
            [n] if n.as_name().is_some() && stmt.body.is_some() => (n.as_name().map(str::to_string), None),
            [] if stmt.body.is_some() => (None, None),
            _ => {
                self.error("syntax", stmt.span, "expected `ref: a.x > b.y` or `ref name: a.x > b.y`");
                return;
            }
        };
        match rest {
            Some(rest) => {
                if let Some(body) = &stmt.body {
                    self.error("syntax", body.span, "a `ref:` line has no body");
                }
                self.ref_line(rest, &stmt.settings, stmt.span, ctx, name);
            }
            None => {
                if let Some(settings) = &stmt.settings {
                    self.error("syntax", settings.span, "put settings on each line of the `ref` block");
                }
                for inner in &stmt.body.as_ref().unwrap().stmts {
                    self.ref_line(&inner.terms, &inner.settings, inner.span, ctx, name.clone());
                }
            }
        }
    }

    fn ref_line(
        &mut self,
        terms: &[Term],
        settings: &Option<Settings>,
        span: Span,
        ctx: Option<usize>,
        name: Option<String>,
    ) {
        let (left, op, right) = match terms {
            [
                Term { kind: TermKind::Path(l), span: ls },
                Term { kind: TermKind::Op(op), .. },
                Term { kind: TermKind::Path(r), span: rs },
            ] if *op != Op::Eq => (path_of(l, *ls), *op, path_of(r, *rs)),
            _ => {
                self.error("syntax", span, "expected `a.x > b.y` (or `<`, `-`, `<>`)");
                return;
            }
        };
        let mut r = PendingRef {
            ctx,
            name,
            left: RefSide::Path(left),
            op,
            right,
            on_delete: None,
            on_update: None,
            color: None,
            note: None,
            span,
        };
        for s in Self::settings_items(settings) {
            match norm_key(&s.key).as_str() {
                "delete" | "on_delete" => r.on_delete = Some(self.value(s.value.as_deref().unwrap_or(&[])).text()),
                "update" | "on_update" => r.on_update = Some(self.value(s.value.as_deref().unwrap_or(&[])).text()),
                "color" => r.color = self.color_value(s),
                "note" => r.note = self.string_value(s),
                "name" => r.name = self.string_value(s),
                _ => self.warning("unknown-setting", s.key_span, format!("unknown relationship setting `{}`", s.key)),
            }
        }
        self.refs.push(r);
    }

    // ---- groups and diagrams -------------------------------------------------------------------------------

    fn group_or_diagram(&mut self, stmt: &Stmt, ctx: Option<usize>, is_group: bool) {
        let what = if is_group { "group" } else { "diagram" };
        let name = match stmt.terms.get(1).map(|t| &t.kind) {
            Some(TermKind::Str(s)) => Some(s.clone()),
            _ => stmt.terms.get(1).and_then(Term::as_name).map(str::to_string),
        };
        let Some(name) = name else {
            self.error("syntax", stmt.terms[0].span, format!("expected a {what} name"));
            return;
        };
        if let Some(extra) = stmt.terms.get(2) {
            self.error("syntax", extra.span, format!("unexpected text after the {what} name"));
        }
        let mut color = None;
        let mut note = None;
        for s in Self::settings_items(&stmt.settings) {
            match norm_key(&s.key).as_str() {
                "color" if is_group => color = self.color_value(s),
                "note" => note = self.string_value(s),
                _ => self.warning("unknown-setting", s.key_span, format!("unknown {what} setting `{}`", s.key)),
            }
        }
        let mut paths = Vec::new();
        for inner in stmt.body.iter().flat_map(|b| &b.stmts) {
            if let Some((key, value)) = as_property(inner)
                && norm_key(key) == "note"
            {
                note = self.string_terms(value, inner.span, "note");
                continue;
            }
            match inner.terms.as_slice() {
                [Term { kind: TermKind::Path(segs), span }] if inner.settings.is_none() && inner.body.is_none() => {
                    paths.push(path_of(segs, *span))
                }
                _ => self.error("syntax", inner.span, "expected a table name, `db.*` or `*`"),
            }
        }
        let target = if is_group {
            self.schema.groups.push(Group { name, color, note, tables: Vec::new(), span: stmt.span });
            MemberTarget::Group(self.schema.groups.len() - 1)
        } else {
            self.schema.diagrams.push(Diagram { name, note, tables: Vec::new(), span: stmt.span });
            MemberTarget::Diagram(self.schema.diagrams.len() - 1)
        };
        self.members.push(PendingMembers { target, ctx, paths });
    }
}

fn member_keywords(engine: Engine) -> &'static str {
    match engine {
        Engine::Postgres => "`table`, `view`, `materialized view`, `enum` or `ref`",
        Engine::MongoDb => "`collection`, `embed`, `view`, `enum` or `ref`",
        Engine::ClickHouse => "`table`, `view`, `materialized view`, `dictionary` or `ref`",
    }
}
