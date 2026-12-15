//! The generic syntax tree. It knows no keywords: every statement is
//! `terms [settings] {body}`. Lowering (`lower.rs`) gives the statements their meaning.

use crate::lexer::{Lexed, Token, TokenKind, lex, unquote};
use crate::span::{Diagnostic, Span};

#[derive(Clone, Debug, PartialEq)]
pub struct SyntaxTree {
    pub stmts: Vec<Stmt>,
    pub comments: Vec<Span>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stmt {
    pub terms: Vec<Term>,
    pub settings: Option<Settings>,
    pub body: Option<Body>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Body {
    pub stmts: Vec<Stmt>,
    /// From `{` to `}` inclusive.
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub items: Vec<Setting>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Setting {
    /// The key words joined by single spaces, as written: `not null`, `default`, `on delete`.
    pub key: String,
    pub key_span: Span,
    /// The terms after `:`, if any.
    pub value: Option<Vec<Term>>,
    pub span: Span,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Gt,
    Lt,
    Minus,
    LtGt,
    Eq,
}

impl Op {
    pub fn as_str(self) -> &'static str {
        match self {
            Op::Gt => ">",
            Op::Lt => "<",
            Op::Minus => "-",
            Op::LtGt => "<>",
            Op::Eq => "=",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Term {
    pub kind: TermKind,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TermKind {
    /// `name`, `"quoted"`, `a.b.c`, `db.*`, `t.(x, y)`.
    Path(Vec<Segment>),
    /// A path directly followed by `(...)`: `varchar(255)`, `Nullable(String)`.
    Call {
        name: Vec<Segment>,
        args: Vec<Vec<Term>>,
    },
    /// `(a, b desc)` not attached to a name.
    Tuple(Vec<Vec<Term>>),
    /// The unquoted value.
    Str(String),
    Num(String),
    /// The text between the backticks.
    Expr(String),
    Color(String),
    Op(Op),
    Colon,
    /// `[]` after a type.
    ArraySuffix,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub kind: SegmentKind,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SegmentKind {
    Name {
        text: String,
        quoted: bool,
    },
    Star,
    /// `(a, b)` at the end of a path: several columns.
    Columns(Vec<(String, Span)>),
}

impl Segment {
    pub fn name(&self) -> Option<&str> {
        match &self.kind {
            SegmentKind::Name { text, .. } => Some(text),
            _ => None,
        }
    }
}

impl Term {
    /// The single name of a one-segment path.
    pub fn as_name(&self) -> Option<&str> {
        match &self.kind {
            TermKind::Path(segs) if segs.len() == 1 => segs[0].name(),
            _ => None,
        }
    }

    /// The name, for keyword comparisons; quoted names never count as keywords.
    pub fn as_keyword(&self) -> Option<&str> {
        match &self.kind {
            TermKind::Path(segs) if segs.len() == 1 => match &segs[0].kind {
                SegmentKind::Name { text, quoted: false } => Some(text),
                _ => None,
            },
            _ => None,
        }
    }

    pub fn is_keyword(&self, kw: &str) -> bool {
        self.as_keyword().is_some_and(|k| k.eq_ignore_ascii_case(kw))
    }
}

pub fn parse(src: &str) -> SyntaxTree {
    let Lexed { tokens, comments, diagnostics } = lex(src);
    let mut p = Parser { src, toks: &tokens, pos: 0, diags: diagnostics };
    let stmts = p.stmts(false);
    SyntaxTree { stmts, comments, diagnostics: p.diags }
}

struct Parser<'a> {
    src: &'a str,
    toks: &'a [Token],
    pos: usize,
    diags: Vec<Diagnostic>,
}

/// Where a list of terms stops.
#[derive(Clone, Copy, PartialEq)]
enum Ctx {
    /// A statement: stops at a line break, `,`, `[`, `{`, `}`.
    Stmt,
    /// Inside `[...]` or `(...)`: line breaks are skipped, stops at `,` and the closing bracket.
    Inner,
}

impl<'a> Parser<'a> {
    fn kind(&self) -> TokenKind {
        self.toks[self.pos].kind
    }

    fn kind_at(&self, ahead: usize) -> TokenKind {
        self.toks.get(self.pos + ahead).map_or(TokenKind::Eof, |t| t.kind)
    }

    fn span(&self) -> Span {
        self.toks[self.pos].span
    }

    fn prev_end(&self) -> Span {
        let end = if self.pos == 0 { 0 } else { self.toks[self.pos - 1].span.end };
        Span { start: end, end }
    }

    fn bump(&mut self) -> Token {
        let t = self.toks[self.pos];
        if t.kind != TokenKind::Eof {
            self.pos += 1;
        }
        t
    }

    fn text(&self, span: Span) -> &'a str {
        &self.src[span.range()]
    }

    fn error(&mut self, span: Span, message: impl Into<String>) {
        self.diags.push(Diagnostic::error("syntax", span, message));
    }

    fn unexpected(&mut self, what: &str) {
        let t = self.toks[self.pos];
        // The lexer already reported invalid characters.
        if t.kind != TokenKind::Error {
            self.error(t.span, format!("expected {what}, found {}", t.kind.describe()));
        }
    }

    fn skip_newlines(&mut self) {
        while self.kind() == TokenKind::Newline {
            self.pos += 1;
        }
    }

    /// Skips to the end of the current statement without consuming `}`; nested brackets are skipped whole.
    fn recover(&mut self) {
        let mut depth = 0usize;
        loop {
            match self.kind() {
                TokenKind::Eof => return,
                TokenKind::Newline | TokenKind::Comma | TokenKind::RBrace if depth == 0 => return,
                TokenKind::LBracket | TokenKind::LParen => depth += 1,
                TokenKind::RBracket | TokenKind::RParen => depth = depth.saturating_sub(1),
                TokenKind::LBrace if depth == 0 => {
                    // Skip a whole stray body so its contents don't become statements of the parent.
                    self.body();
                    continue;
                }
                _ => {}
            }
            self.pos += 1;
        }
    }

    fn stmts(&mut self, in_body: bool) -> Vec<Stmt> {
        let mut out = Vec::new();
        loop {
            match self.kind() {
                TokenKind::Newline | TokenKind::Comma => self.pos += 1,
                TokenKind::Eof => break,
                TokenKind::RBrace if in_body => break,
                TokenKind::RBrace => {
                    self.error(self.span(), "unexpected `}` without a matching `{`");
                    self.pos += 1;
                }
                _ => {
                    let before = self.pos;
                    if let Some(stmt) = self.stmt() {
                        out.push(stmt);
                    }
                    if self.pos == before {
                        // No progress: drop the token so we never loop forever.
                        self.unexpected("a statement");
                        self.pos += 1;
                    }
                }
            }
        }
        out
    }

    fn stmt(&mut self) -> Option<Stmt> {
        let start = self.span();
        let terms = self.terms(Ctx::Stmt);
        let settings = if self.kind() == TokenKind::LBracket { Some(self.settings()) } else { None };
        // A body may start on the next line: `table users\n{`.
        let mut look = 0;
        while self.kind_at(look) == TokenKind::Newline {
            look += 1;
        }
        let body = if self.kind_at(look) == TokenKind::LBrace && (!terms.is_empty() || settings.is_some()) {
            self.pos += look;
            Some(self.body())
        } else {
            None
        };
        if terms.is_empty() && settings.is_none() && body.is_none() {
            return None;
        }
        let end = self.prev_end();
        if body.is_none() {
            match self.kind() {
                TokenKind::Newline | TokenKind::Comma | TokenKind::RBrace | TokenKind::Eof => {}
                _ => {
                    self.unexpected("the end of the statement");
                    self.recover();
                }
            }
        }
        Some(Stmt { terms, settings, body, span: start.to(end) })
    }

    fn body(&mut self) -> Body {
        let open = self.bump().span;
        let stmts = self.stmts(true);
        let span = if self.kind() == TokenKind::RBrace {
            open.to(self.bump().span)
        } else {
            self.error(open, "unclosed `{`");
            open.to(self.prev_end())
        };
        Body { stmts, span }
    }

    fn settings(&mut self) -> Settings {
        let open = self.bump().span;
        let mut items = Vec::new();
        loop {
            self.skip_newlines();
            match self.kind() {
                TokenKind::RBracket => {
                    let close = self.bump().span;
                    return Settings { items, span: open.to(close) };
                }
                TokenKind::LBrace | TokenKind::RBrace | TokenKind::Eof => {
                    self.error(open, "unclosed `[`");
                    return Settings { items, span: open.to(self.prev_end()) };
                }
                TokenKind::Comma => {
                    self.error(self.span(), "empty setting");
                    self.pos += 1;
                    continue;
                }
                _ => {}
            }
            match self.setting() {
                Some(s) => items.push(s),
                None => self.skip_setting(),
            }
            self.skip_newlines();
            match self.kind() {
                TokenKind::Comma => self.pos += 1,
                TokenKind::RBracket | TokenKind::LBrace | TokenKind::RBrace | TokenKind::Eof => {}
                _ => {
                    self.unexpected("`,` or `]`");
                    self.skip_setting();
                }
            }
        }
    }

    fn skip_setting(&mut self) {
        let mut depth = 0usize;
        loop {
            match self.kind() {
                TokenKind::Eof | TokenKind::LBrace | TokenKind::RBrace => return,
                TokenKind::Comma | TokenKind::RBracket if depth == 0 => return,
                TokenKind::LParen | TokenKind::LBracket => depth += 1,
                TokenKind::RParen | TokenKind::RBracket => depth = depth.saturating_sub(1),
                _ => {}
            }
            self.pos += 1;
        }
    }

    fn setting(&mut self) -> Option<Setting> {
        if self.kind() != TokenKind::Ident {
            self.unexpected("a setting name");
            return None;
        }
        let first = self.span();
        let mut words = Vec::new();
        // The words of a key stay on one line: `not null`, `on delete`.
        while self.kind() == TokenKind::Ident {
            let span = self.bump().span;
            words.push(self.text(span));
        }
        let key_span = first.to(self.toks[self.pos - 1].span);
        let key = words.join(" ");
        if self.kind() != TokenKind::Colon {
            return Some(Setting { key, key_span, value: None, span: key_span });
        }
        self.pos += 1;
        let value = self.terms(Ctx::Inner);
        if value.is_empty() {
            self.unexpected("a value");
        }
        let span = key_span.to(self.prev_end());
        Some(Setting { key, key_span, value: Some(value), span })
    }

    fn terms(&mut self, ctx: Ctx) -> Vec<Term> {
        let mut out = Vec::new();
        loop {
            if ctx == Ctx::Inner {
                self.skip_newlines();
            }
            let span = self.span();
            let kind = match self.kind() {
                TokenKind::Ident | TokenKind::QuotedIdent | TokenKind::Star => {
                    let (segs, span) = self.path();
                    if self.kind() == TokenKind::LParen {
                        let (args, args_span) = self.group();
                        out.push(Term { kind: TermKind::Call { name: segs, args }, span: span.to(args_span) });
                    } else {
                        out.push(Term { kind: TermKind::Path(segs), span });
                    }
                    continue;
                }
                TokenKind::LParen => {
                    let (items, span) = self.group();
                    out.push(Term { kind: TermKind::Tuple(items), span });
                    continue;
                }
                TokenKind::LBracket if self.kind_at(1) == TokenKind::RBracket => {
                    self.pos += 2;
                    out.push(Term { kind: TermKind::ArraySuffix, span: span.to(self.prev_end()) });
                    continue;
                }
                TokenKind::String => TermKind::Str(unquote(self.text(span))),
                TokenKind::Number => TermKind::Num(self.text(span).to_string()),
                TokenKind::Expr => {
                    let t = self.text(span);
                    let inner = t.strip_prefix('`').unwrap_or(t);
                    TermKind::Expr(inner.strip_suffix('`').unwrap_or(inner).to_string())
                }
                TokenKind::Color => TermKind::Color(self.text(span).to_string()),
                TokenKind::Gt => TermKind::Op(Op::Gt),
                TokenKind::Lt => TermKind::Op(Op::Lt),
                TokenKind::Minus => TermKind::Op(Op::Minus),
                TokenKind::LtGt => TermKind::Op(Op::LtGt),
                TokenKind::Eq => TermKind::Op(Op::Eq),
                TokenKind::Colon => TermKind::Colon,
                TokenKind::Dot => {
                    self.error(span, "unexpected `.`");
                    self.pos += 1;
                    continue;
                }
                TokenKind::Error => {
                    self.pos += 1;
                    continue;
                }
                _ => break,
            };
            self.pos += 1;
            out.push(Term { kind, span });
        }
        out
    }

    /// `a.b."c".*` or `t.(x, y)`; the current token is a name or `*`.
    fn path(&mut self) -> (Vec<Segment>, Span) {
        let mut segs = vec![self.segment()];
        while self.kind() == TokenKind::Dot {
            let dot = self.bump().span;
            match self.kind() {
                TokenKind::Ident | TokenKind::QuotedIdent | TokenKind::Star => segs.push(self.segment()),
                TokenKind::LParen => {
                    let open = self.span();
                    let (items, span) = self.group();
                    let mut cols = Vec::new();
                    for item in items {
                        match item.as_slice() {
                            [t] if t.as_name().is_some() => cols.push((t.as_name().unwrap().to_string(), t.span)),
                            _ => {
                                let s = item.first().map_or(open, |t| t.span);
                                self.error(s, "expected a column name");
                            }
                        }
                    }
                    segs.push(Segment { kind: SegmentKind::Columns(cols), span });
                    break;
                }
                _ => {
                    self.error(dot, "expected a name after `.`");
                    break;
                }
            }
        }
        let span = segs[0].span.to(segs.last().unwrap().span);
        (segs, span)
    }

    fn segment(&mut self) -> Segment {
        let t = self.bump();
        let kind = match t.kind {
            TokenKind::Star => SegmentKind::Star,
            TokenKind::QuotedIdent => SegmentKind::Name { text: unquote(self.text(t.span)), quoted: true },
            _ => SegmentKind::Name { text: self.text(t.span).to_string(), quoted: false },
        };
        Segment { kind, span: t.span }
    }

    /// `( terms, terms, ... )`; the current token is `(`.
    fn group(&mut self) -> (Vec<Vec<Term>>, Span) {
        let open = self.bump().span;
        let mut items = Vec::new();
        loop {
            self.skip_newlines();
            match self.kind() {
                TokenKind::RParen => {
                    let close = self.bump().span;
                    return (items, open.to(close));
                }
                TokenKind::Eof | TokenKind::LBrace | TokenKind::RBrace | TokenKind::RBracket => {
                    self.error(open, "unclosed `(`");
                    return (items, open.to(self.prev_end()));
                }
                _ => {}
            }
            let before = self.pos;
            let item = self.terms(Ctx::Inner);
            if !item.is_empty() {
                items.push(item);
            }
            self.skip_newlines();
            match self.kind() {
                TokenKind::Comma => self.pos += 1,
                TokenKind::RParen => {}
                TokenKind::Eof | TokenKind::LBrace | TokenKind::RBrace | TokenKind::RBracket => {}
                _ => {
                    self.unexpected("`,` or `)`");
                    if self.pos == before || matches!(self.kind(), TokenKind::LBracket) {
                        self.pos += 1;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(src: &str) -> SyntaxTree {
        parse(src)
    }

    fn clean(src: &str) -> SyntaxTree {
        let t = parse(src);
        assert!(t.diagnostics.is_empty(), "unexpected diagnostics: {:?}", t.diagnostics);
        t
    }

    fn names(segs: &[Segment]) -> Vec<String> {
        segs.iter()
            .map(|s| match &s.kind {
                SegmentKind::Name { text, .. } => text.clone(),
                SegmentKind::Star => "*".into(),
                SegmentKind::Columns(c) => {
                    format!("({})", c.iter().map(|x| x.0.as_str()).collect::<Vec<_>>().join(","))
                }
            })
            .collect()
    }

    #[test]
    fn table_with_columns() {
        let t = clean("table users [color: #fff] {\n  id bigserial [pk]\n  email varchar(255) [unique, not null]\n}");
        assert_eq!(t.stmts.len(), 1);
        let s = &t.stmts[0];
        assert!(s.terms[0].is_keyword("TABLE"));
        assert_eq!(s.terms[1].as_name(), Some("users"));
        let settings = s.settings.as_ref().unwrap();
        assert_eq!(settings.items[0].key, "color");
        let body = s.body.as_ref().unwrap();
        assert_eq!(body.stmts.len(), 2);
        let email = &body.stmts[1];
        assert!(matches!(&email.terms[1].kind, TermKind::Call { args, .. } if args.len() == 1));
        let keys: Vec<_> = email.settings.as_ref().unwrap().items.iter().map(|s| s.key.as_str()).collect();
        assert_eq!(keys, vec!["unique", "not null"]);
    }

    #[test]
    fn statement_spans_cover_their_text() {
        let src = "table t {\n  a int\n}\nref: a.b > c.d";
        let t = clean(src);
        assert_eq!(t.stmts[0].span.text(src), "table t {\n  a int\n}");
        assert_eq!(t.stmts[0].body.as_ref().unwrap().stmts[0].span.text(src), "a int");
        assert_eq!(t.stmts[1].span.text(src), "ref: a.b > c.d");
    }

    #[test]
    fn paths_stars_and_composites() {
        let t = clean("ref: main.t.(a, b) > \"other db\".u.*");
        let terms = &t.stmts[0].terms;
        assert_eq!(terms.len(), 5);
        let TermKind::Path(left) = &terms[2].kind else { panic!() };
        assert_eq!(names(left), vec!["main", "t", "(a,b)"]);
        assert_eq!(terms[3].kind, TermKind::Op(Op::Gt));
        let TermKind::Path(right) = &terms[4].kind else { panic!() };
        assert_eq!(names(right), vec!["other db", "u", "*"]);
    }

    #[test]
    fn nested_type_calls_and_arrays() {
        let t = clean("a Map(String, Array(Nullable(UInt64)))\nb int[][] [not null]\nc Enum8('x' = 1, 'y' = -2)");
        let TermKind::Call { args, .. } = &t.stmts[0].terms[1].kind else { panic!() };
        assert_eq!(args.len(), 2);
        assert!(matches!(&args[1][0].kind, TermKind::Call { .. }));
        assert_eq!(t.stmts[1].terms.len(), 4);
        assert_eq!(t.stmts[1].terms[2].kind, TermKind::ArraySuffix);
        let TermKind::Call { args, .. } = &t.stmts[2].terms[1].kind else { panic!() };
        assert_eq!(args[1].len(), 3);
        assert_eq!(args[1][2].kind, TermKind::Num("-2".into()));
    }

    #[test]
    fn multi_word_types() {
        let t = clean("created_at timestamp with time zone [not null]");
        assert_eq!(t.stmts[0].terms.len(), 5);
    }

    #[test]
    fn settings_span_lines_and_values() {
        let t = clean("x int [\n  default: `now()`,\n  note: '''\n    multi\n    line\n  ''',\n  ref: > users.id\n]");
        let items = &t.stmts[0].settings.as_ref().unwrap().items;
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].value.as_ref().unwrap()[0].kind, TermKind::Expr("now()".into()));
        assert_eq!(items[1].value.as_ref().unwrap()[0].kind, TermKind::Str("multi\nline".into()));
        let r = items[2].value.as_ref().unwrap();
        assert_eq!(r[0].kind, TermKind::Op(Op::Gt));
        assert!(matches!(&r[1].kind, TermKind::Path(p) if p.len() == 2));
    }

    #[test]
    fn commas_separate_statements_in_bodies() {
        let t = clean("enum s { a, b, c [note: 'x'] }\ngroup g { m.a, m.b }");
        assert_eq!(t.stmts[0].body.as_ref().unwrap().stmts.len(), 3);
        assert_eq!(t.stmts[1].body.as_ref().unwrap().stmts.len(), 2);
    }

    #[test]
    fn body_on_the_next_line() {
        let t = clean("table t\n{\n  a int\n}");
        assert!(t.stmts[0].body.is_some());
    }

    #[test]
    fn tuples_in_index_bodies() {
        let t = clean("indexes {\n  (a, b desc) [unique]\n  `lower(email)`\n}");
        let body = t.stmts[0].body.as_ref().unwrap();
        let TermKind::Tuple(items) = &body.stmts[0].terms[0].kind else { panic!() };
        assert_eq!(items[1].len(), 2);
        assert!(matches!(body.stmts[1].terms[0].kind, TermKind::Expr(_)));
    }

    #[test]
    fn nested_bodies() {
        let t = clean("mongodb app {\n collection o {\n  shipping {\n   geo { lat double, lng double }\n  }\n }\n}");
        let coll = &t.stmts[0].body.as_ref().unwrap().stmts[0];
        let shipping = &coll.body.as_ref().unwrap().stmts[0];
        let geo = &shipping.body.as_ref().unwrap().stmts[0];
        assert_eq!(geo.body.as_ref().unwrap().stmts.len(), 2);
    }

    #[test]
    fn recovers_from_a_broken_line() {
        let t = tree("table t {\n  a int [pk\n  b int\n}\ntable u {\n  c int ] junk\n  d int\n}");
        assert!(!t.diagnostics.is_empty());
        // Both tables still exist.
        assert_eq!(t.stmts.len(), 2);
        let u = t.stmts[1].body.as_ref().unwrap();
        assert!(u.stmts.iter().any(|s| s.terms.first().and_then(Term::as_name) == Some("d")));
    }

    #[test]
    fn stray_closing_brace_and_unclosed_body() {
        let t = tree("}\ntable t {\n  a int\n");
        assert_eq!(t.diagnostics.len(), 2);
        assert_eq!(t.stmts.len(), 1);
        assert_eq!(t.stmts[0].body.as_ref().unwrap().stmts.len(), 1);
    }

    #[test]
    fn junk_after_settings_is_reported() {
        let t = tree("a int [pk] extra stuff\nb int");
        assert_eq!(t.diagnostics.len(), 1);
        assert_eq!(t.stmts.len(), 2);
    }

    #[test]
    fn empty_input_and_only_comments() {
        assert!(clean("").stmts.is_empty());
        assert!(clean("// nothing\n/* here */").stmts.is_empty());
    }
}
