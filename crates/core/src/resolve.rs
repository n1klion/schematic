//! Name resolution: relationships, embedded document types, enum types, view lineage, group and diagram members.

use std::collections::HashMap;

use crate::lower::{Lowerer, MemberTarget, PathRef, PendingRef, RefSide, Seg};
use crate::model::*;
use crate::span::{Diagnostic, Span};
use crate::syntax::Op;

struct Names {
    databases: HashMap<String, usize>,
    /// (database, local name) → table.
    local: HashMap<(usize, String), usize>,
    /// local name → tables in any database.
    global: HashMap<String, Vec<usize>>,
}

enum Lookup {
    Found(usize),
    Missing(String),
    Ambiguous(String),
}

impl Names {
    fn new(schema: &Schema) -> Names {
        let mut databases = HashMap::new();
        for (i, d) in schema.databases.iter().enumerate() {
            databases.entry(d.name.clone()).or_insert(i);
        }
        let mut local = HashMap::new();
        let mut global: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, t) in schema.tables.iter().enumerate() {
            let name = t.local_name();
            local.entry((t.database, name.clone())).or_insert(i);
            global.entry(name).or_default().push(i);
        }
        Names { databases, local, global }
    }

    fn in_db(&self, schema: &Schema, db: usize, name: &[&str]) -> Option<usize> {
        let joined = name.join(".");
        if let Some(&t) = self.local.get(&(db, joined)) {
            return Some(t);
        }
        // `public.users` is `users` in PostgreSQL.
        if schema.databases[db].engine == Engine::Postgres && name.len() == 2 && name[0] == "public" {
            return self.local.get(&(db, name[1].to_string())).copied();
        }
        None
    }

    fn table(&self, schema: &Schema, name: &[&str], ctx: Option<usize>) -> Lookup {
        if name.is_empty() {
            return Lookup::Missing("expected a table name".into());
        }
        if name.len() >= 2
            && let Some(&db) = self.databases.get(name[0])
            && let Some(t) = self.in_db(schema, db, &name[1..])
        {
            return Lookup::Found(t);
        }
        if let Some(db) = ctx
            && let Some(t) = self.in_db(schema, db, name)
        {
            return Lookup::Found(t);
        }
        let joined = name.join(".");
        match self.global.get(&joined).map(Vec::as_slice) {
            Some([t]) => Lookup::Found(*t),
            Some(many) => {
                let ids: Vec<String> = many.iter().map(|&t| format!("`{}`", schema.tables[t].id)).collect();
                Lookup::Ambiguous(format!(
                    "`{joined}` matches several tables: {}; write the database name",
                    ids.join(", ")
                ))
            }
            None => {
                let mut msg = format!("no table `{joined}`");
                let candidates =
                    schema.tables.iter().map(|t| t.id.as_str()).chain(self.global.keys().map(String::as_str));
                if let Some(s) = suggest(&joined, candidates) {
                    msg.push_str(&format!("; did you mean `{s}`?"));
                }
                Lookup::Missing(msg)
            }
        }
    }
}

/// The closest candidate: same name in another case, or at most two edits away.
fn suggest<'a>(name: &str, candidates: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    let lower = name.to_lowercase();
    let mut best: Option<(usize, &str)> = None;
    for c in candidates {
        let d = if c.to_lowercase() == lower { 0 } else { distance(&lower, &c.to_lowercase()) };
        if d <= 2 && best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, c));
        }
    }
    best.map(|(_, c)| c)
}

fn distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len().abs_diff(b.len()) > 2 {
        return 3;
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = cur;
    }
    prev[b.len()]
}

fn names_of(segs: &[Seg]) -> Option<Vec<&str>> {
    segs.iter()
        .map(|s| match s {
            Seg::Name(n) => Some(n.as_str()),
            _ => None,
        })
        .collect()
}

impl Lowerer<'_> {
    pub fn resolve(&mut self) {
        let names = Names::new(&self.schema);
        self.resolve_types(&names);
        let refs = std::mem::take(&mut self.refs);
        for r in refs {
            self.resolve_ref(&names, r);
        }
        self.embedding_refs();
        self.resolve_lineage(&names);
        self.resolve_members(&names);
    }

    fn column_in(&self, table: usize, name: &str, span: Span) -> Result<usize, Diagnostic> {
        let t = &self.schema.tables[table];
        t.column(name).ok_or_else(|| {
            let mut msg = format!("table `{}` has no column `{name}`", t.id);
            if let Some(s) = suggest(name, t.columns.iter().map(|c| c.name.as_str())) {
                msg.push_str(&format!("; did you mean `{s}`?"));
            }
            Diagnostic::error("unresolved", span, msg)
        })
    }

    fn lookup_error(lookup: Lookup, span: Span) -> Diagnostic {
        match lookup {
            Lookup::Ambiguous(m) => Diagnostic::error("ambiguous", span, m),
            Lookup::Missing(m) => Diagnostic::error("unresolved", span, m),
            Lookup::Found(_) => unreachable!(),
        }
    }

    /// A relationship end: `table.column`, `table.(a, b)`, or a bare `table` meaning its primary key.
    fn endpoint(&self, names: &Names, path: &PathRef, ctx: Option<usize>) -> Result<(usize, Vec<usize>), Diagnostic> {
        let span = path.span;
        match path.segs.split_last() {
            Some((Seg::Columns(cols), table_segs)) => {
                let Some(tn) = names_of(table_segs) else {
                    return Err(Diagnostic::error("unresolved", span, "expected `table.(a, b)`"));
                };
                let table = match names.table(&self.schema, &tn, ctx) {
                    Lookup::Found(t) => t,
                    other => return Err(Self::lookup_error(other, span)),
                };
                let cols = cols.iter().map(|(c, s)| self.column_in(table, c, *s)).collect::<Result<Vec<_>, _>>()?;
                Ok((table, cols))
            }
            Some((Seg::Name(column), table_segs)) => {
                let Some(tn) = names_of(table_segs) else {
                    return Err(Diagnostic::error("unresolved", span, "`*` is not allowed here"));
                };
                // First as `table.column`, then the whole path as a table.
                let as_column = if tn.is_empty() { None } else { Some(names.table(&self.schema, &tn, ctx)) };
                if let Some(Lookup::Found(t)) = as_column
                    && let Some(c) = self.schema.tables[t].column(column)
                {
                    return Ok((t, vec![c]));
                }
                let mut whole = tn.clone();
                whole.push(column);
                if let Lookup::Found(t) = names.table(&self.schema, &whole, ctx) {
                    let pk = self.schema.tables[t].primary_key();
                    if pk.is_empty() {
                        let id = &self.schema.tables[t].id;
                        return Err(Diagnostic::error(
                            "unresolved",
                            span,
                            format!("table `{id}` has no primary key; write the column: `{id}.column`"),
                        ));
                    }
                    return Ok((t, pk));
                }
                match as_column {
                    Some(Lookup::Found(t)) => Err(self.column_in(t, column, span).unwrap_err()),
                    Some(other) => Err(Self::lookup_error(other, span)),
                    None => Err(Self::lookup_error(names.table(&self.schema, &whole, ctx), span)),
                }
            }
            _ => Err(Diagnostic::error("unresolved", span, "`*` is not allowed here")),
        }
    }

    fn resolve_ref(&mut self, names: &Names, r: PendingRef) {
        let left = match &r.left {
            RefSide::Column(t, c) => Ok((*t, vec![*c])),
            RefSide::Path(p) => self.endpoint(names, p, r.ctx),
        };
        let right = self.endpoint(names, &r.right, r.ctx);
        let (left, right) = match (left, right) {
            (Ok(l), Ok(r)) => (l, r),
            (l, r) => {
                self.diags.extend(l.err());
                self.diags.extend(r.err());
                return;
            }
        };
        if left.1.len() != right.1.len() {
            self.error_at(
                "ref-mismatch",
                r.span,
                format!("the left side has {} column(s) and the right side {}", left.1.len(), right.1.len()),
            );
            return;
        }
        let (fc, tc) = match r.op {
            Op::Gt => (Cardinality::Many, Cardinality::One),
            Op::Lt => (Cardinality::One, Cardinality::Many),
            Op::Minus => (Cardinality::One, Cardinality::One),
            Op::LtGt | Op::Eq => (Cardinality::Many, Cardinality::Many),
        };
        let mut rf = Ref {
            kind: RefKind::Reference,
            name: r.name,
            cross_database: self.schema.tables[left.0].database != self.schema.tables[right.0].database,
            from: Endpoint { table: left.0, columns: left.1, cardinality: fc },
            to: Endpoint { table: right.0, columns: right.1, cardinality: tc },
            on_delete: r.on_delete,
            on_update: r.on_update,
            color: r.color,
            note: r.note,
            optional: false,
            span: r.span,
        };
        if r.op != Op::LtGt {
            let child = rf.child().clone();
            let table = &mut self.schema.tables[child.table];
            rf.optional = child.columns.iter().any(|&c| table.columns[c].nullable());
            for &c in &child.columns {
                table.columns[c].fk = true;
            }
        }
        self.schema.refs.push(rf);
    }

    fn error_at(&mut self, code: &'static str, span: Span, msg: String) {
        self.diags.push(Diagnostic::error(code, span, msg));
    }

    /// Column types naming an `embed` (MongoDB) or an `enum`.
    fn resolve_types(&mut self, names: &Names) {
        let mut enums: HashMap<(usize, &str), usize> = HashMap::new();
        for (i, e) in self.schema.enums.iter().enumerate() {
            enums.entry((e.database, e.name.as_str())).or_insert(i);
        }
        let mut found_embeds = Vec::new();
        let mut found_enums = Vec::new();
        for (ti, t) in self.schema.tables.iter().enumerate() {
            for (ci, c) in t.columns.iter().enumerate() {
                if c.embed.is_some() || c.ty.name.is_empty() || !c.ty.args.is_empty() {
                    continue;
                }
                let parts: Vec<&str> = c.ty.name.split('.').collect();
                if c.ty.name.contains(' ') {
                    continue;
                }
                // `db.Name` or `Name` in the same database.
                let (db, name) = match parts.as_slice() {
                    [name] => (Some(t.database), *name),
                    [db, name] => (names.databases.get(*db).copied(), *name),
                    _ => (None, ""),
                };
                let Some(db) = db else { continue };
                if self.schema.databases[t.database].engine == Engine::MongoDb
                    && let Some(&e) = names.local.get(&(db, name.to_string()))
                    && self.schema.tables[e].kind == TableKind::Embed
                    && self.schema.tables[e].owner.is_none()
                {
                    found_embeds.push((ti, ci, e));
                } else if let Some(&e) = enums.get(&(db, name)) {
                    found_enums.push((ti, ci, e));
                }
            }
        }
        for (t, c, e) in found_embeds {
            self.schema.tables[t].columns[c].embed = Some(e);
        }
        for (t, c, e) in found_enums {
            self.schema.tables[t].columns[c].enum_type = Some(e);
        }
    }

    /// One embedding relationship per field that holds an embedded document.
    fn embedding_refs(&mut self) {
        for ti in 0..self.schema.tables.len() {
            for ci in 0..self.schema.tables[ti].columns.len() {
                let col = &self.schema.tables[ti].columns[ci];
                let Some(embed) = col.embed else { continue };
                let many = col.ty.array_dims > 0;
                let span = col.ty.span;
                self.schema.refs.push(Ref {
                    kind: RefKind::Embedding,
                    name: None,
                    from: Endpoint { table: ti, columns: vec![ci], cardinality: Cardinality::One },
                    to: Endpoint {
                        table: embed,
                        columns: Vec::new(),
                        cardinality: if many { Cardinality::Many } else { Cardinality::One },
                    },
                    on_delete: None,
                    on_update: None,
                    color: None,
                    note: None,
                    cross_database: false,
                    optional: col.nullable(),
                    span,
                });
            }
        }
    }

    fn resolve_table_path(&mut self, names: &Names, path: &PathRef, ctx: Option<usize>) -> Option<usize> {
        let Some(n) = names_of(&path.segs) else {
            self.error_at("unresolved", path.span, "expected a table name".into());
            return None;
        };
        match names.table(&self.schema, &n, ctx) {
            Lookup::Found(t) => Some(t),
            other => {
                self.diags.push(Self::lookup_error(other, path.span));
                None
            }
        }
    }

    fn resolve_lineage(&mut self, names: &Names) {
        let lineage = std::mem::take(&mut self.lineage);
        for l in lineage {
            let ctx = Some(self.schema.tables[l.table].database);
            let mut pairs = Vec::new();
            for src in &l.sources {
                if let Some(s) = self.resolve_table_path(names, src, ctx) {
                    pairs.push((s, l.table, src.span));
                }
            }
            if let Some(target) = &l.target
                && let Some(t) = self.resolve_table_path(names, target, ctx)
            {
                pairs.push((l.table, t, target.span));
            }
            for (from, to, span) in pairs {
                let cross = self.schema.tables[from].database != self.schema.tables[to].database;
                self.schema.refs.push(Ref {
                    kind: RefKind::Lineage,
                    name: None,
                    from: Endpoint { table: from, columns: Vec::new(), cardinality: Cardinality::One },
                    to: Endpoint { table: to, columns: Vec::new(), cardinality: Cardinality::One },
                    on_delete: None,
                    on_update: None,
                    color: None,
                    note: None,
                    cross_database: cross,
                    optional: false,
                    span,
                });
            }
        }
    }

    fn resolve_members(&mut self, names: &Names) {
        let members = std::mem::take(&mut self.members);
        // Embedded documents follow their parents into groups and diagrams.
        let mut embeds: HashMap<usize, Vec<usize>> = HashMap::new();
        for r in &self.schema.refs {
            if r.kind == RefKind::Embedding {
                embeds.entry(r.from.table).or_default().push(r.to.table);
            }
        }
        for m in members {
            let mut tables: Vec<usize> = Vec::new();
            for path in &m.paths {
                match path.segs.as_slice() {
                    [Seg::Star] => tables.extend(0..self.schema.tables.len()),
                    [Seg::Name(db), Seg::Star] => match names.databases.get(db) {
                        Some(&d) => tables
                            .extend((0..self.schema.tables.len()).filter(|&t| self.schema.tables[t].database == d)),
                        None => self.error_at("unresolved", path.span, format!("no database `{db}`")),
                    },
                    _ => {
                        if let Some(t) = self.resolve_table_path(names, path, m.ctx) {
                            tables.push(t);
                        }
                    }
                }
            }
            // Dedupe in order; each table is expanded once, so embed cycles end.
            let mut seen = vec![false; self.schema.tables.len()];
            let mut ordered = Vec::with_capacity(tables.len());
            let mut i = 0;
            while i < tables.len() {
                let t = tables[i];
                i += 1;
                if std::mem::replace(&mut seen[t], true) {
                    continue;
                }
                ordered.push(t);
                if let Some(children) = embeds.get(&t) {
                    tables.extend(children.iter().copied().filter(|&c| !seen[c]));
                }
            }
            let tables = ordered;
            match m.target {
                MemberTarget::Group(g) => self.schema.groups[g].tables = tables,
                MemberTarget::Diagram(d) => self.schema.diagrams[d].tables = tables,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_distance() {
        assert_eq!(distance("users", "user"), 1);
        assert_eq!(distance("customer_id", "custmer_id"), 1);
        assert_eq!(suggest("Users", ["users", "orders"].into_iter()), Some("users"));
        assert_eq!(suggest("xyz", ["users"].into_iter()), None);
    }
}
