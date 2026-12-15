//! Semantic diff of two schemas: what was added, removed, changed or renamed, independent of formatting and order.
//! Used by the revision history and by proposals.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::model::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Removed,
    Changed,
    /// The object got a new id; `renamed_from` has the old one. Field changes may come with it.
    Renamed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Object {
    Project,
    Database,
    Table,
    Column,
    Index,
    Ref,
    Enum,
    Group,
    Diagram,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Change {
    pub kind: ChangeKind,
    pub object: Object,
    /// `main`, `main.users`, `main.users.email`, `main.users (a, b)`, `main.orders.(user_id) > main.users.(id)`.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub renamed_from: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<FieldChange>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FieldChange {
    pub field: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Diff {
    pub changes: Vec<Change>,
}

impl Diff {
    pub fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }

    /// One line per change: `+ table main.users`, `~ column main.users.email: type varchar → text`.
    pub fn summary(&self) -> String {
        self.changes.iter().map(Change::to_string).collect::<Vec<_>>().join("\n")
    }

    /// Old column id → new column id for renamed columns (also through renamed tables), for moving comments.
    pub fn column_renames(&self) -> HashMap<String, String> {
        let mut out = HashMap::new();
        for c in &self.changes {
            if c.object == Object::Column
                && c.kind == ChangeKind::Renamed
                && let Some(from) = &c.renamed_from
            {
                out.insert(from.clone(), c.id.clone());
            }
        }
        out
    }
}

impl std::fmt::Display for Change {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let sign = match self.kind {
            ChangeKind::Added => "+",
            ChangeKind::Removed => "-",
            ChangeKind::Changed => "~",
            ChangeKind::Renamed => "→",
        };
        let object = serde_json::to_value(self.object).unwrap();
        write!(f, "{sign} {} ", object.as_str().unwrap())?;
        match &self.renamed_from {
            Some(from) => write!(f, "{from} → {}", self.id)?,
            None => write!(f, "{}", self.id)?,
        }
        if !self.fields.is_empty() {
            let parts: Vec<String> = self
                .fields
                .iter()
                .map(|c| match (&c.old, &c.new) {
                    (Some(o), Some(n)) => format!("{} {o} → {n}", c.field),
                    (None, Some(n)) => format!("{} set to {n}", c.field),
                    (Some(o), None) => format!("{} {o} removed", c.field),
                    (None, None) => c.field.clone(),
                })
                .collect();
            write!(f, ": {}", parts.join(", "))?;
        }
        Ok(())
    }
}

/// Compares two schemas. Spans, order and formatting don't matter.
pub fn diff(old: &Schema, new: &Schema) -> Diff {
    let mut d = Differ { old, new, out: Vec::new() };
    d.project();
    d.databases();
    d.tables();
    d.refs();
    d.enums();
    d.groups();
    d.diagrams();
    Diff { changes: d.out }
}

struct Differ<'a> {
    old: &'a Schema,
    new: &'a Schema,
    out: Vec<Change>,
}

struct Fields(Vec<FieldChange>);

impl Fields {
    fn new() -> Self {
        Fields(Vec::new())
    }

    fn cmp<T: PartialEq + ToString>(&mut self, field: &str, old: Option<T>, new: Option<T>) {
        if old != new {
            self.0.push(FieldChange {
                field: field.into(),
                old: old.map(|v| v.to_string()),
                new: new.map(|v| v.to_string()),
            });
        }
    }

    fn flag(&mut self, field: &str, old: bool, new: bool) {
        if old != new {
            self.0.push(FieldChange { field: field.into(), old: Some(old.to_string()), new: Some(new.to_string()) });
        }
    }

    fn opts(&mut self, prefix: &str, old: &[Opt], new: &[Opt]) {
        let o: HashMap<&str, String> = old.iter().map(|x| (x.key.as_str(), x.value.text())).collect();
        let n: HashMap<&str, String> = new.iter().map(|x| (x.key.as_str(), x.value.text())).collect();
        let mut keys: Vec<&str> = o.keys().chain(n.keys()).copied().collect::<HashSet<_>>().into_iter().collect();
        keys.sort_unstable();
        for k in keys {
            self.cmp(&format!("{prefix}{k}"), o.get(k).cloned(), n.get(k).cloned());
        }
    }

    /// A list of members (enum values, group tables), compared as a set; old and new lists are reported in full.
    fn members(&mut self, field: &str, old: &[String], new: &[String]) {
        let (os, ns): (HashSet<&String>, HashSet<&String>) = (old.iter().collect(), new.iter().collect());
        if os != ns {
            self.0.push(FieldChange { field: field.into(), old: Some(old.join(", ")), new: Some(new.join(", ")) });
        }
    }
}

fn opt_text(v: &Option<Value>) -> Option<String> {
    v.as_ref().map(Value::text)
}

impl Differ<'_> {
    fn push(&mut self, kind: ChangeKind, object: Object, id: String, renamed_from: Option<String>, fields: Fields) {
        if kind == ChangeKind::Changed && fields.0.is_empty() {
            return;
        }
        self.out.push(Change { kind, object, id, renamed_from, fields: fields.0 });
    }

    fn project(&mut self) {
        let (o, n) = (self.old.project.as_ref(), self.new.project.as_ref());
        match (o, n) {
            (None, None) => {}
            (None, Some(p)) => {
                self.push(ChangeKind::Added, Object::Project, p.name.clone().unwrap_or_default(), None, Fields::new())
            }
            (Some(p), None) => {
                self.push(ChangeKind::Removed, Object::Project, p.name.clone().unwrap_or_default(), None, Fields::new())
            }
            (Some(a), Some(b)) => {
                let mut f = Fields::new();
                f.cmp("name", a.name.clone(), b.name.clone());
                f.cmp("note", a.note.clone(), b.note.clone());
                f.opts("", &a.options, &b.options);
                self.push(ChangeKind::Changed, Object::Project, b.name.clone().unwrap_or_default(), None, f);
            }
        }
    }

    fn databases(&mut self) {
        let old: HashMap<&str, &Database> = self.old.databases.iter().map(|d| (d.name.as_str(), d)).collect();
        let new: HashSet<&str> = self.new.databases.iter().map(|d| d.name.as_str()).collect();
        for d in &self.new.databases {
            match old.get(d.name.as_str()) {
                None => self.push(ChangeKind::Added, Object::Database, d.name.clone(), None, Fields::new()),
                Some(o) => {
                    let mut f = Fields::new();
                    f.cmp("engine", Some(o.engine.name()), Some(d.engine.name()));
                    f.cmp("note", o.note.clone(), d.note.clone());
                    f.opts("", &o.options, &d.options);
                    self.push(ChangeKind::Changed, Object::Database, d.name.clone(), None, f);
                }
            }
        }
        for d in &self.old.databases {
            if !new.contains(d.name.as_str()) {
                self.push(ChangeKind::Removed, Object::Database, d.name.clone(), None, Fields::new());
            }
        }
    }

    fn tables(&mut self) {
        let old_ids: HashMap<&str, usize> =
            self.old.tables.iter().enumerate().map(|(i, t)| (t.id.as_str(), i)).collect();
        let new_ids: HashSet<&str> = self.new.tables.iter().map(|t| t.id.as_str()).collect();
        let added: Vec<usize> =
            (0..self.new.tables.len()).filter(|&i| !old_ids.contains_key(self.new.tables[i].id.as_str())).collect();
        let removed: Vec<usize> =
            (0..self.old.tables.len()).filter(|&i| !new_ids.contains(self.old.tables[i].id.as_str())).collect();
        let renames = match_renames(&removed, &added, |o, n| {
            let (a, b) = (&self.old.tables[o], &self.new.tables[n]);
            fn names(t: &Table) -> HashSet<&str> {
                t.columns.iter().map(|c| c.name.as_str()).collect()
            }
            a.kind == b.kind
                && a.owner.is_some() == b.owner.is_some()
                && self.old.databases[a.database].name == self.new.databases[b.database].name
                && !a.columns.is_empty()
                && names(a) == names(b)
        });
        let renamed_new: HashMap<usize, usize> = renames.iter().map(|&(o, n)| (n, o)).collect();
        let renamed_old: HashSet<usize> = renames.iter().map(|&(o, _)| o).collect();
        for (ni, t) in self.new.tables.iter().enumerate() {
            if let Some(&oi) = old_ids.get(t.id.as_str()) {
                self.table(oi, ni, false);
            } else if let Some(&oi) = renamed_new.get(&ni) {
                self.table(oi, ni, true);
            } else {
                self.push(ChangeKind::Added, Object::Table, t.id.clone(), None, Fields::new());
            }
        }
        for oi in removed {
            if !renamed_old.contains(&oi) {
                self.push(ChangeKind::Removed, Object::Table, self.old.tables[oi].id.clone(), None, Fields::new());
            }
        }
    }

    fn table(&mut self, oi: usize, ni: usize, renamed: bool) {
        let (o, n) = (&self.old.tables[oi], &self.new.tables[ni]);
        let mut f = Fields::new();
        f.cmp("kind", Some(o.kind.keyword()), Some(n.kind.keyword()));
        f.cmp("color", o.color.clone(), n.color.clone());
        f.cmp("note", o.note.clone(), n.note.clone());
        f.cmp("query", o.query.clone(), n.query.clone());
        f.opts("", &o.options, &n.options);
        let kind = if renamed { ChangeKind::Renamed } else { ChangeKind::Changed };
        self.push(kind, Object::Table, n.id.clone(), renamed.then(|| o.id.clone()), f);

        // Columns.
        let old_cols: HashMap<&str, usize> = o.columns.iter().enumerate().map(|(i, c)| (c.name.as_str(), i)).collect();
        let new_cols: HashSet<&str> = n.columns.iter().map(|c| c.name.as_str()).collect();
        let added: Vec<usize> =
            (0..n.columns.len()).filter(|&i| !old_cols.contains_key(n.columns[i].name.as_str())).collect();
        let removed: Vec<usize> =
            (0..o.columns.len()).filter(|&i| !new_cols.contains(o.columns[i].name.as_str())).collect();
        let renames = match_renames(&removed, &added, |a, b| same_column(&o.columns[a], &n.columns[b]));
        let renamed_new: HashMap<usize, usize> = renames.iter().map(|&(a, b)| (b, a)).collect();
        let renamed_old: HashSet<usize> = renames.iter().map(|&(a, _)| a).collect();
        for (ci, c) in n.columns.iter().enumerate() {
            let id = format!("{}.{}", n.id, c.name);
            if let Some(&oc) = old_cols.get(c.name.as_str()) {
                let fields = column_fields(&o.columns[oc], c);
                // A renamed table renames all its columns, so comments can follow them.
                let kind = if renamed { ChangeKind::Renamed } else { ChangeKind::Changed };
                if renamed || !fields.0.is_empty() {
                    self.push(kind, Object::Column, id, renamed.then(|| format!("{}.{}", o.id, c.name)), fields);
                }
            } else if let Some(&oc) = renamed_new.get(&ci) {
                let fields = column_fields(&o.columns[oc], c);
                self.push(
                    ChangeKind::Renamed,
                    Object::Column,
                    id,
                    Some(format!("{}.{}", o.id, o.columns[oc].name)),
                    fields,
                );
            } else {
                self.push(ChangeKind::Added, Object::Column, id, None, Fields::new());
            }
        }
        for oc in removed {
            if !renamed_old.contains(&oc) {
                self.push(
                    ChangeKind::Removed,
                    Object::Column,
                    format!("{}.{}", o.id, o.columns[oc].name),
                    None,
                    Fields::new(),
                );
            }
        }

        // Indexes, keyed by their columns.
        let key = |t: &Table, i: &Index| format!("{} {}", t.id, index_columns(i));
        let old_ix: HashMap<String, &Index> = o.indexes.iter().map(|i| (key(n, i), i)).collect();
        let new_ix: HashSet<String> = n.indexes.iter().map(|i| key(n, i)).collect();
        for i in &n.indexes {
            let id = key(n, i);
            match old_ix.get(&id) {
                None => self.push(ChangeKind::Added, Object::Index, id, None, Fields::new()),
                Some(oi) => {
                    let mut f = Fields::new();
                    f.flag("pk", oi.pk, i.pk);
                    f.flag("unique", oi.unique, i.unique);
                    f.cmp("name", oi.name.clone(), i.name.clone());
                    f.cmp("type", oi.kind.clone(), i.kind.clone());
                    f.cmp("note", oi.note.clone(), i.note.clone());
                    f.opts("", &oi.options, &i.options);
                    self.push(ChangeKind::Changed, Object::Index, id, None, f);
                }
            }
        }
        for i in &o.indexes {
            let id = key(n, i);
            if !new_ix.contains(&id) {
                self.push(ChangeKind::Removed, Object::Index, id, None, Fields::new());
            }
        }
    }

    fn refs(&mut self) {
        let sig = |s: &Schema, r: &Ref| {
            let end = |e: &Endpoint| {
                let t = &s.tables[e.table];
                let cols: Vec<&str> = e.columns.iter().map(|&c| t.columns[c].name.as_str()).collect();
                format!("{}.({})", t.id, cols.join(", "))
            };
            let op = match (r.from.cardinality, r.to.cardinality) {
                (Cardinality::Many, Cardinality::One) => ">",
                (Cardinality::One, Cardinality::Many) => "<",
                (Cardinality::One, Cardinality::One) => "-",
                (Cardinality::Many, Cardinality::Many) => "<>",
            };
            format!("{} {op} {}", end(&r.from), end(&r.to))
        };
        let refs = |s: &Schema| -> Vec<(String, usize)> {
            s.refs
                .iter()
                .enumerate()
                .filter(|(_, r)| r.kind == RefKind::Reference)
                .map(|(i, r)| (sig(s, r), i))
                .collect()
        };
        let old: HashMap<String, usize> = refs(self.old).into_iter().collect();
        let new = refs(self.new);
        let new_set: HashSet<&String> = new.iter().map(|(s, _)| s).collect();
        for (id, ni) in &new {
            match old.get(id) {
                None => self.push(ChangeKind::Added, Object::Ref, id.clone(), None, Fields::new()),
                Some(&oi) => {
                    let (a, b) = (&self.old.refs[oi], &self.new.refs[*ni]);
                    let mut f = Fields::new();
                    f.cmp("name", a.name.clone(), b.name.clone());
                    f.cmp("on_delete", a.on_delete.clone(), b.on_delete.clone());
                    f.cmp("on_update", a.on_update.clone(), b.on_update.clone());
                    f.cmp("color", a.color.clone(), b.color.clone());
                    f.cmp("note", a.note.clone(), b.note.clone());
                    self.push(ChangeKind::Changed, Object::Ref, id.clone(), None, f);
                }
            }
        }
        let mut removed: Vec<&String> = old.keys().filter(|k| !new_set.contains(k)).collect();
        removed.sort_by_key(|k| old[*k]);
        for id in removed {
            self.push(ChangeKind::Removed, Object::Ref, id.clone(), None, Fields::new());
        }
    }

    fn enums(&mut self) {
        let old: HashMap<&str, &Enum> = self.old.enums.iter().map(|e| (e.id.as_str(), e)).collect();
        let new: HashSet<&str> = self.new.enums.iter().map(|e| e.id.as_str()).collect();
        for e in &self.new.enums {
            match old.get(e.id.as_str()) {
                None => self.push(ChangeKind::Added, Object::Enum, e.id.clone(), None, Fields::new()),
                Some(o) => {
                    let mut f = Fields::new();
                    let names = |e: &Enum| e.values.iter().map(|v| v.name.clone()).collect::<Vec<_>>();
                    f.members("values", &names(o), &names(e));
                    f.cmp("note", o.note.clone(), e.note.clone());
                    self.push(ChangeKind::Changed, Object::Enum, e.id.clone(), None, f);
                }
            }
        }
        for e in &self.old.enums {
            if !new.contains(e.id.as_str()) {
                self.push(ChangeKind::Removed, Object::Enum, e.id.clone(), None, Fields::new());
            }
        }
    }

    fn groups(&mut self) {
        let ids = |s: &Schema, tables: &[usize]| tables.iter().map(|&t| s.tables[t].id.clone()).collect::<Vec<_>>();
        let old: HashMap<&str, &Group> = self.old.groups.iter().map(|g| (g.name.as_str(), g)).collect();
        let new: HashSet<&str> = self.new.groups.iter().map(|g| g.name.as_str()).collect();
        for g in &self.new.groups {
            match old.get(g.name.as_str()) {
                None => self.push(ChangeKind::Added, Object::Group, g.name.clone(), None, Fields::new()),
                Some(o) => {
                    let mut f = Fields::new();
                    f.members("tables", &ids(self.old, &o.tables), &ids(self.new, &g.tables));
                    f.cmp("color", o.color.clone(), g.color.clone());
                    f.cmp("note", o.note.clone(), g.note.clone());
                    self.push(ChangeKind::Changed, Object::Group, g.name.clone(), None, f);
                }
            }
        }
        for g in &self.old.groups {
            if !new.contains(g.name.as_str()) {
                self.push(ChangeKind::Removed, Object::Group, g.name.clone(), None, Fields::new());
            }
        }
    }

    fn diagrams(&mut self) {
        let ids = |s: &Schema, tables: &[usize]| tables.iter().map(|&t| s.tables[t].id.clone()).collect::<Vec<_>>();
        let old: HashMap<&str, &Diagram> = self.old.diagrams.iter().map(|d| (d.name.as_str(), d)).collect();
        let new: HashSet<&str> = self.new.diagrams.iter().map(|d| d.name.as_str()).collect();
        for d in &self.new.diagrams {
            match old.get(d.name.as_str()) {
                None => self.push(ChangeKind::Added, Object::Diagram, d.name.clone(), None, Fields::new()),
                Some(o) => {
                    let mut f = Fields::new();
                    f.members("tables", &ids(self.old, &o.tables), &ids(self.new, &d.tables));
                    f.cmp("note", o.note.clone(), d.note.clone());
                    self.push(ChangeKind::Changed, Object::Diagram, d.name.clone(), None, f);
                }
            }
        }
        for d in &self.old.diagrams {
            if !new.contains(d.name.as_str()) {
                self.push(ChangeKind::Removed, Object::Diagram, d.name.clone(), None, Fields::new());
            }
        }
    }
}

fn column_fields(o: &Column, n: &Column) -> Fields {
    let mut f = Fields::new();
    f.cmp("type", Some(o.ty.text.as_str()), Some(n.ty.text.as_str()));
    f.flag("pk", o.pk, n.pk);
    f.flag("not_null", o.not_null, n.not_null);
    f.flag("unique", o.unique, n.unique);
    f.flag("increment", o.increment, n.increment);
    f.cmp("default", opt_text(&o.default), opt_text(&n.default));
    f.cmp("note", o.note.clone(), n.note.clone());
    f.opts("", &o.options, &n.options);
    f
}

/// Same definition apart from the name: a rename candidate.
fn same_column(a: &Column, b: &Column) -> bool {
    column_fields(a, b).0.is_empty()
}

fn index_columns(i: &Index) -> String {
    let parts: Vec<String> = i
        .columns
        .iter()
        .map(|p| {
            let e = if p.is_expression { format!("`{}`", p.expr) } else { p.expr.clone() };
            match &p.order {
                Some(o) => format!("{e} {o}"),
                None => e,
            }
        })
        .collect();
    format!("({})", parts.join(", "))
}

/// Pairs removed and added items that `same` says are one item renamed. Only unambiguous pairs count:
/// an item with several candidates (on either side) is treated as removed or added.
fn match_renames(removed: &[usize], added: &[usize], same: impl Fn(usize, usize) -> bool) -> Vec<(usize, usize)> {
    let mut pairs = Vec::new();
    for &o in removed {
        let candidates: Vec<usize> = added.iter().copied().filter(|&n| same(o, n)).collect();
        if let [n] = candidates.as_slice() {
            let rivals = removed.iter().filter(|&&r| same(r, *n)).count();
            if rivals == 1 {
                pairs.push((o, *n));
            }
        }
    }
    pairs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse;

    fn changes(old: &str, new: &str) -> Vec<String> {
        diff(&parse(old), &parse(new)).changes.iter().map(Change::to_string).collect()
    }

    #[test]
    fn same_schema_formatted_differently_has_no_changes() {
        let a = include_str!("../../../spec/examples/analytics.schm");
        let b = crate::format::format(&a.replace("\n\n", "\n")).unwrap();
        assert!(diff(&parse(a), &parse(&b)).is_empty());
        // Reordering tables and columns doesn't matter either.
        assert!(
            changes(
                "postgres d { table a { x int\n y int }\n table b { z int } }",
                "postgres d { table b { z int }\n table a { y int\n x int } }"
            )
            .is_empty()
        );
    }

    #[test]
    fn tables_and_columns() {
        let c = changes(
            "postgres d { table a { id int [pk]\n name text\n gone int }\n table old { x int } }",
            "postgres d { table a { id bigint [pk]\n name text [not null, note: 'Full name']\n added text }\n table b { y int } }",
        );
        assert_eq!(
            c,
            vec![
                "~ column d.a.id: type int → bigint",
                "~ column d.a.name: not_null false → true, note set to Full name",
                "+ column d.a.added",
                "- column d.a.gone",
                "+ table d.b",
                "- table d.old",
            ]
        );
    }

    #[test]
    fn renamed_column_and_table() {
        let d = diff(
            &parse("postgres d { table users { id int [pk]\n mail text [not null] } }"),
            &parse("postgres d { table people { id int [pk]\n email text [not null] } }"),
        );
        // Column sets differ (mail vs email), so the table is not detected as renamed.
        assert_eq!(d.summary(), "+ table d.people\n- table d.users");
        let d = diff(
            &parse("postgres d { table users { id int [pk]\n mail text [not null] } }"),
            &parse("postgres d { table users { id int [pk]\n email text [not null] } }"),
        );
        assert_eq!(d.summary(), "→ column d.users.mail → d.users.email");
        assert_eq!(d.column_renames()["d.users.mail"], "d.users.email");
        let d = diff(
            &parse("postgres d { table users [note: 'x'] { id int [pk]\n name text } }"),
            &parse("postgres d { table people [note: 'y'] { id int [pk]\n name text } }"),
        );
        assert_eq!(
            d.summary(),
            "→ table d.users → d.people: note x → y\n→ column d.users.id → d.people.id\n→ column d.users.name → d.people.name"
        );
        assert_eq!(d.column_renames()["d.users.name"], "d.people.name");
    }

    #[test]
    fn same_definition_in_place_is_a_rename() {
        let c =
            changes("postgres d { table t { id int\n gone int } }", "postgres d { table t { id int\n added int } }");
        assert_eq!(c, vec!["→ column d.t.gone → d.t.added"]);
    }

    #[test]
    fn ambiguous_renames_are_add_and_remove() {
        let c = changes("postgres d { table t { a int\n b int } }", "postgres d { table t { c int\n d int } }");
        assert_eq!(c, vec!["+ column d.t.c", "+ column d.t.d", "- column d.t.a", "- column d.t.b"]);
    }

    #[test]
    fn refs_indexes_and_options() {
        let c = changes(
            "postgres d { table a { id int [pk] }\n table b { a_id int [ref: > a.id]\n indexes { a_id } } }\nclickhouse c { table e [engine: MergeTree, order_by: `x`] { x UInt8 } }",
            "postgres d { table a { id int [pk] }\n table b { a_id int\n indexes { a_id [unique] } }\n ref: b.a_id > a.id [delete: cascade] }\nclickhouse c { table e [engine: ReplacingMergeTree, order_by: `x`, ttl: `x + 1`] { x UInt8 } }",
        );
        assert_eq!(
            c,
            vec![
                "~ index d.b (a_id): unique false → true",
                "~ table c.e: engine MergeTree → ReplacingMergeTree, ttl set to x + 1",
                "~ ref d.b.(a_id) > d.a.(id): on_delete set to cascade",
            ]
        );
        let c = changes(
            "postgres d { table a { id int [pk] }\n table b { a_id int [ref: > a.id] } }",
            "postgres d { table a { id int [pk] }\n table b { a_id int [ref: - a.id] } }",
        );
        assert_eq!(c, vec!["+ ref d.b.(a_id) - d.a.(id)", "- ref d.b.(a_id) > d.a.(id)"]);
    }

    #[test]
    fn enums_groups_diagrams_databases() {
        let c = changes(
            "postgres d { enum s { a, b }\n table t { x int } }\ngroup g { d.t }\ndiagram v { d.t }",
            "postgres d [note: 'main'] { enum s { a, c }\n table t { x int }\n table u { y int } }\nmongodb m { }\ngroup g [color: #fff] { d.t, d.u }",
        );
        assert_eq!(
            c,
            vec![
                "~ database d: note set to main",
                "+ database m",
                "+ table d.u",
                "~ enum d.s: values a, b → a, c",
                "~ group g: tables d.t → d.t, d.u, color set to #fff",
                "- diagram v",
            ]
        );
    }

    #[test]
    fn json_shape() {
        let d = diff(&parse("postgres d { table t { a int } }"), &parse("postgres d { table t { a text } }"));
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json["changes"][0]["kind"], "changed");
        assert_eq!(json["changes"][0]["object"], "column");
        assert_eq!(json["changes"][0]["fields"][0]["new"], "text");
        assert!(json["changes"][0].get("renamed_from").is_none());
    }
}
