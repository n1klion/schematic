//! The formatter: canonical whitespace and indentation, everything else kept as written.
//!
//! It works on the syntax tree, so comments, unknown constructs, keyword case and one-line bodies
//! (`enum s { a, b }`) survive. Blank lines between statements are kept (at most one in a row).

use crate::span::{Diagnostic, Span};
use crate::syntax::{self, Body, SegmentKind, Settings, Stmt, Term, TermKind};

const INDENT: &str = "  ";
/// One-line bodies longer than this are split into lines.
const MAX_INLINE: usize = 100;

/// Formats a `.schm` file. Fails only on syntax errors, since the text could not be reproduced faithfully;
/// other problems (unknown names, types) don't matter here.
pub fn format(src: &str) -> Result<String, Vec<Diagnostic>> {
    let tree = syntax::parse(src);
    if !tree.diagnostics.is_empty() {
        let mut diags = tree.diagnostics;
        crate::span::finish_diagnostics(src, &mut diags);
        return Err(diags);
    }
    let mut f = Formatter {
        src,
        comments: &tree.comments,
        next_comment: 0,
        skip_until: 0,
        out: String::with_capacity(src.len()),
    };
    f.stmts(&tree.stmts, 0, 0, src.len() as u32, true);
    while f.out.ends_with("\n\n") {
        f.out.pop();
    }
    if !f.out.is_empty() && !f.out.ends_with('\n') {
        f.out.push('\n');
    }
    Ok(f.out)
}

struct Formatter<'a> {
    src: &'a str,
    comments: &'a [Span],
    next_comment: usize,
    /// Statements before this offset were already written on a joined line.
    skip_until: u32,
    out: String,
}

impl Formatter<'_> {
    fn indent(&mut self, level: usize) {
        for _ in 0..level {
            self.out.push_str(INDENT);
        }
    }

    /// Whether the source has an empty line between two offsets.
    fn blank_between(&self, from: u32, to: u32) -> bool {
        let between = &self.src[from as usize..to.max(from) as usize];
        let parts: Vec<&str> = between.split('\n').collect();
        parts.len() > 2 && parts[1..parts.len() - 1].iter().any(|l| l.trim().is_empty())
    }

    fn comment_text(&self, span: Span) -> &str {
        span.text(self.src).trim_end()
    }

    /// Writes the comments that start before `before` as their own lines.
    fn leading_comments(&mut self, before: u32, level: usize, last_end: &mut u32, first: &mut bool) {
        while let Some(&c) = self.comments.get(self.next_comment) {
            if c.start >= before {
                break;
            }
            self.next_comment += 1;
            if !*first && self.blank_between(*last_end, c.start) {
                self.out.push('\n');
            }
            self.indent(level);
            let text = self.comment_text(c).to_string();
            self.out.push_str(&text);
            self.out.push('\n');
            *last_end = c.end;
            *first = false;
        }
    }

    /// A comment on the same line, right after `end`.
    fn trailing_comment(&mut self, end: u32) {
        if let Some(&c) = self.comments.get(self.next_comment)
            && c.start >= end
            && !self.src[end as usize..c.start as usize].contains('\n')
        {
            self.next_comment += 1;
            self.out.push_str("  ");
            let text = self.comment_text(c).to_string();
            self.out.push_str(&text);
        }
    }

    /// `join`: keep `a, b` written on one line together (off when a long one-line body is being split).
    fn stmts(&mut self, stmts: &[Stmt], level: usize, start: u32, end: u32, join: bool) {
        let mut last_end = start;
        let mut first = true;
        for (i, stmt) in stmts.iter().enumerate() {
            if stmt.span.start < self.skip_until {
                continue;
            }
            self.leading_comments(stmt.span.start, level, &mut last_end, &mut first);
            if !first && self.blank_between(last_end, stmt.span.start) {
                self.out.push('\n');
            }
            self.indent(level);
            self.stmt(stmt, level);
            // `a, b, c` written on one line stays on one line.
            let mut prev = stmt;
            for next in &stmts[i + 1..] {
                if !join || !self.same_line(prev, next) {
                    break;
                }
                self.out.push_str(", ");
                self.stmt(next, level);
                prev = next;
            }
            self.trailing_comment(prev.span.end);
            self.out.push('\n');
            last_end = prev.span.end;
            first = false;
            self.skip_until = prev.span.end;
        }
        self.leading_comments(end, level, &mut last_end, &mut first);
    }

    fn stmt(&mut self, stmt: &Stmt, level: usize) {
        // Comments inside a statement but outside its body (in multi-line settings) move above it.
        let body_start = stmt.body.as_ref().map_or(stmt.span.end, |b| b.span.start);
        if self.comments.get(self.next_comment).is_some_and(|c| c.start < body_start) {
            let line_start = self.out.len() - INDENT.len() * level;
            self.out.truncate(line_start);
            let (mut last, mut first) = (stmt.span.start, true);
            self.leading_comments(body_start, level, &mut last, &mut first);
            self.indent(level);
        }
        let terms = terms(&stmt.terms, level);
        self.out.push_str(&terms);
        if let Some(s) = &stmt.settings {
            if !terms.is_empty() {
                self.out.push(' ');
            }
            self.out.push_str(&settings(s, level));
        }
        if let Some(body) = &stmt.body {
            self.out.push(' ');
            self.body(body, level);
        }
    }

    fn body(&mut self, body: &Body, level: usize) {
        if body.stmts.is_empty() && !self.has_comment_in(body.span) {
            self.out.push_str("{}");
            return;
        }
        if let Some(inline) = self.inline_body(body) {
            self.out.push_str(&inline);
            return;
        }
        self.out.push('{');
        self.trailing_comment(body.span.start + 1);
        self.out.push('\n');
        let join = body.span.text(self.src).contains('\n');
        self.stmts(&body.stmts, level + 1, body.span.start + 1, body.span.end, join);
        self.indent(level);
        self.out.push('}');
    }

    /// Whether `next` follows `prev` on the same source line, separated by a comma, with no comment between.
    fn same_line(&self, prev: &Stmt, next: &Stmt) -> bool {
        let one_line = |s: &Stmt| !s.span.text(self.src).contains('\n');
        let between = &self.src[prev.span.end as usize..next.span.start as usize];
        one_line(prev)
            && one_line(next)
            && between.trim() == ","
            && self.comments.get(self.next_comment).is_none_or(|c| c.start >= next.span.end)
    }

    fn has_comment_in(&self, span: Span) -> bool {
        self.comments.get(self.next_comment).is_some_and(|c| c.start < span.end)
    }

    /// `{ a, b }` when the body was written on one line, has no comments, holds no nested bodies and stays short.
    fn inline_body(&self, body: &Body) -> Option<String> {
        if body.span.text(self.src).contains('\n')
            || self.has_comment_in(body.span)
            || body.stmts.iter().any(|s| s.body.is_some())
        {
            return None;
        }
        let mut parts = Vec::new();
        for s in &body.stmts {
            // Inline bodies never contain line breaks, so the level is irrelevant.
            let mut text = terms(&s.terms, 0);
            if let Some(set) = &s.settings {
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(&settings(set, 0));
            }
            if text.contains('\n') {
                return None;
            }
            parts.push(text);
        }
        let text = format!("{{ {} }}", parts.join(", "));
        (text.len() <= MAX_INLINE).then_some(text)
    }
}

/// Canonical text of a list of terms; also used by the model for type and raw value text.
pub(crate) fn terms(terms: &[Term], level: usize) -> String {
    let mut out = String::new();
    for (i, t) in terms.iter().enumerate() {
        let attach = matches!(t.kind, TermKind::Colon | TermKind::ArraySuffix);
        if i > 0 && !attach {
            out.push(' ');
        }
        out.push_str(&term(t, level));
    }
    out
}

fn term(t: &Term, level: usize) -> String {
    match &t.kind {
        TermKind::Path(segs) => path(segs),
        TermKind::Call { name, args } => format!("{}({})", path(name), list(args, level)),
        TermKind::Tuple(items) => format!("({})", list(items, level)),
        TermKind::Str(s) => string(s, level),
        TermKind::Num(n) => n.clone(),
        TermKind::Expr(e) => format!("`{e}`"),
        TermKind::Color(c) => c.clone(),
        TermKind::Op(op) => op.as_str().to_string(),
        TermKind::Colon => ":".into(),
        TermKind::ArraySuffix => "[]".into(),
    }
}

fn list(items: &[Vec<Term>], level: usize) -> String {
    items.iter().map(|i| terms(i, level)).collect::<Vec<_>>().join(", ")
}

fn path(segs: &[syntax::Segment]) -> String {
    segs.iter()
        .map(|s| match &s.kind {
            SegmentKind::Name { text, quoted } => {
                if *quoted || !is_plain(text) {
                    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
                } else {
                    text.clone()
                }
            }
            SegmentKind::Star => "*".into(),
            SegmentKind::Columns(cols) => {
                format!("({})", cols.iter().map(|c| c.0.as_str()).collect::<Vec<_>>().join(", "))
            }
        })
        .collect::<Vec<_>>()
        .join(".")
}

fn is_plain(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80)
}

/// A string literal: `'...'`, or `'''...'''` for multi-line text that survives dedenting. Multi-line text is
/// indented one level deeper than its statement, and the closing `'''` lines up with the statement.
fn string(s: &str, level: usize) -> String {
    if s.contains('\n') && triple_safe(s) {
        let body = s.replace('\\', "\\\\").replace("'''", "\\'''");
        let pad = INDENT.repeat(level + 1);
        let lines: Vec<String> =
            body.lines().map(|l| if l.is_empty() { String::new() } else { format!("{pad}{l}") }).collect();
        return format!("'''\n{}\n{}'''", lines.join("\n"), INDENT.repeat(level));
    }
    let escaped = s.replace('\\', "\\\\").replace('\'', "\\'").replace('\n', "\\n").replace('\t', "\\t");
    format!("'{escaped}'")
}

/// Multi-line text keeps its exact value in `'''` form only if dedenting won't change it.
fn triple_safe(s: &str) -> bool {
    let min_indent = s.lines().filter(|l| !l.trim().is_empty()).map(|l| l.len() - l.trim_start().len()).min();
    min_indent == Some(0) && !s.starts_with('\n') && !s.ends_with('\n') && !s.contains('\r') && !s.contains('\t')
}

fn settings(s: &Settings, level: usize) -> String {
    let items: Vec<String> = s
        .items
        .iter()
        .map(|i| match &i.value {
            Some(v) => format!("{}: {}", i.key, terms(v, level)),
            None => i.key.clone(),
        })
        .collect();
    format!("[{}]", items.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fmt(src: &str) -> String {
        format(src).unwrap_or_else(|d| panic!("{d:?}"))
    }

    #[test]
    fn indents_and_spaces() {
        let src =
            "postgres   main{\ntable users[color:#fff]{\n      id   bigserial[pk,not null]\n  tags text [ ]\n}\n}";
        assert_eq!(
            fmt(src),
            "postgres main {\n  table users [color: #fff] {\n    id bigserial [pk, not null]\n    tags text[]\n  }\n}\n"
        );
    }

    #[test]
    fn keeps_one_line_bodies_and_blank_lines() {
        let src = "postgres db {\n  enum s {a,b ,c}\n\n\n\n  table t {\n    a int\n\n    b int\n  }\n}\n";
        assert_eq!(fmt(src), "postgres db {\n  enum s { a, b, c }\n\n  table t {\n    a int\n\n    b int\n  }\n}\n");
    }

    #[test]
    fn keeps_comments() {
        let src = "// head\npostgres db { // trailing\n  // above t\n  table t {\n    a int // about a\n    /* block */\n  }\n  // end of db\n}\n// tail";
        assert_eq!(
            fmt(src),
            "// head\npostgres db {  // trailing\n  // above t\n  table t {\n    a int  // about a\n    /* block */\n  }\n  // end of db\n}\n// tail\n"
        );
    }

    #[test]
    fn comment_inside_settings_moves_above() {
        let src = "postgres db {\n  table t {\n    a int [\n      // why\n      pk\n    ]\n  }\n}";
        assert_eq!(fmt(src), "postgres db {\n  table t {\n    // why\n    a int [pk]\n  }\n}\n");
    }

    #[test]
    fn refs_paths_and_calls() {
        let src = "ref fk:a.(x,y)>b.(x,y) [delete:cascade]\nref :\"my db\".t.c<>u.c\nx Map( String , Array(UInt8) )\nk Enum8('a'=1,'b'=-2)";
        assert_eq!(
            fmt(src),
            "ref fk: a.(x, y) > b.(x, y) [delete: cascade]\nref: \"my db\".t.c <> u.c\nx Map(String, Array(UInt8))\nk Enum8('a' = 1, 'b' = -2)\n"
        );
    }

    #[test]
    fn strings() {
        assert_eq!(string("it's", 0), r"'it\'s'");
        assert_eq!(string("a\nb", 0), "'''\n  a\n  b\n'''");
        assert_eq!(string("a\n\nb", 1), "'''\n    a\n\n    b\n  '''");
        // Leading indentation would be lost by dedenting, so it stays escaped.
        assert_eq!(string("  a\n  b", 0), r"'  a\n  b'");
        assert_eq!(string("x '''y''' z\nw", 0), "'''\n  x \\'''y\\''' z\n  w\n'''");
    }

    #[test]
    fn multiline_note_round_trips() {
        let src = "project p {\n  note: '''\n        First.\n          Indented.\n        Last.\n  '''\n}";
        let out = fmt(src);
        assert_eq!(out, "project p {\n  note: '''\n    First.\n      Indented.\n    Last.\n  '''\n}\n");
        assert_eq!(crate::parse(&out).project.unwrap().note.as_deref(), Some("First.\n  Indented.\nLast."));
    }

    #[test]
    fn long_inline_bodies_are_split() {
        let cols: Vec<String> = (0..20).map(|i| format!("column_{i} int")).collect();
        let src = format!("postgres db {{ table t {{ {} }} }}", cols.join(", "));
        let out = fmt(&src);
        assert!(out.contains("table t {\n    column_0 int\n"), "{out}");
        assert!(out.starts_with("postgres db {\n"), "{out}");
    }

    #[test]
    fn syntax_errors_are_refused() {
        assert!(format("postgres db { table t { a int [pk }").is_err());
    }

    #[test]
    fn empty_bodies_and_files() {
        assert_eq!(fmt("postgres db {   }"), "postgres db {}\n");
        assert_eq!(fmt(""), "");
        assert_eq!(fmt("// only\n"), "// only\n");
    }
}
