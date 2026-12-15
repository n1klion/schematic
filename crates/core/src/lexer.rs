//! Turns source text into tokens. Never fails: problems become diagnostics and lexing goes on.

use crate::span::{Diagnostic, Span};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    Ident,
    /// `"any name"`
    QuotedIdent,
    /// `'text'` or `'''text'''`
    String,
    Number,
    /// `` `expression` ``
    Expr,
    /// `#3b82f6`
    Color,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    LParen,
    RParen,
    Comma,
    Colon,
    Dot,
    Star,
    Gt,
    Lt,
    Minus,
    LtGt,
    Eq,
    /// A line break or `;`.
    Newline,
    /// Something that could not be lexed (already reported).
    Error,
    Eof,
}

impl TokenKind {
    pub fn describe(self) -> &'static str {
        use TokenKind::*;
        match self {
            Ident => "a name",
            QuotedIdent => "a quoted name",
            String => "a string",
            Number => "a number",
            Expr => "an expression",
            Color => "a color",
            LBrace => "`{`",
            RBrace => "`}`",
            LBracket => "`[`",
            RBracket => "`]`",
            LParen => "`(`",
            RParen => "`)`",
            Comma => "`,`",
            Colon => "`:`",
            Dot => "`.`",
            Star => "`*`",
            Gt => "`>`",
            Lt => "`<`",
            Minus => "`-`",
            LtGt => "`<>`",
            Eq => "`=`",
            Newline => "the end of the line",
            Error => "an invalid character",
            Eof => "the end of the file",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Token {
    pub kind: TokenKind,
    pub span: Span,
}

pub struct Lexed {
    pub tokens: Vec<Token>,
    /// Spans of comments, kept for the formatter.
    pub comments: Vec<Span>,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn lex(src: &str) -> Lexed {
    let mut lx = Lexer {
        src: src.as_bytes(),
        pos: 0,
        out: Lexed { tokens: Vec::new(), comments: Vec::new(), diagnostics: Vec::new() },
    };
    lx.out.tokens.reserve(src.len() / 4);
    lx.run();
    lx.out
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

struct Lexer<'a> {
    src: &'a [u8],
    pos: usize,
    out: Lexed,
}

impl Lexer<'_> {
    fn peek(&self, ahead: usize) -> u8 {
        self.src.get(self.pos + ahead).copied().unwrap_or(0)
    }

    fn push(&mut self, kind: TokenKind, start: usize) {
        self.out.tokens.push(Token { kind, span: Span::new(start, self.pos) });
    }

    fn error(&mut self, start: usize, message: &str) {
        self.out.diagnostics.push(Diagnostic::error("syntax", Span::new(start, self.pos), message));
    }

    /// Whether a `-` here starts a negative number rather than the one-to-one operator.
    fn minus_starts_number(&self) -> bool {
        if !self.peek(1).is_ascii_digit() {
            return false;
        }
        matches!(
            self.out.tokens.last().map(|t| t.kind),
            Some(TokenKind::Colon | TokenKind::Comma | TokenKind::LParen | TokenKind::LBracket | TokenKind::Eq)
        )
    }

    fn run(&mut self) {
        use TokenKind::*;
        while self.pos < self.src.len() {
            let start = self.pos;
            let b = self.src[self.pos];
            match b {
                b' ' | b'\t' | b'\r' => self.pos += 1,
                b'\n' | b';' => {
                    self.pos += 1;
                    self.push(Newline, start);
                }
                b'/' if self.peek(1) == b'/' => {
                    while self.pos < self.src.len() && self.src[self.pos] != b'\n' {
                        self.pos += 1;
                    }
                    self.out.comments.push(Span::new(start, self.pos));
                }
                b'/' if self.peek(1) == b'*' => {
                    self.pos += 2;
                    loop {
                        if self.pos >= self.src.len() {
                            self.error(start, "unclosed `/*` comment");
                            break;
                        }
                        if self.src[self.pos] == b'*' && self.peek(1) == b'/' {
                            self.pos += 2;
                            break;
                        }
                        self.pos += 1;
                    }
                    self.out.comments.push(Span::new(start, self.pos));
                }
                b'\'' => self.string(start),
                b'"' => self.delimited(start, b'"', QuotedIdent, false, "unclosed quoted name"),
                b'`' => self.delimited(start, b'`', Expr, true, "unclosed `` ` `` expression"),
                b'#' => {
                    self.pos += 1;
                    while self.peek(0).is_ascii_alphanumeric() {
                        self.pos += 1;
                    }
                    let hex = &self.src[start + 1..self.pos];
                    if matches!(hex.len(), 3 | 4 | 6 | 8) && hex.iter().all(u8::is_ascii_hexdigit) {
                        self.push(Color, start);
                    } else {
                        self.error(start, "a color is `#` followed by 3, 4, 6 or 8 hex digits");
                        self.push(Error, start);
                    }
                }
                b'-' if self.minus_starts_number() => {
                    self.pos += 1;
                    self.word(start);
                }
                b'{' => self.single(LBrace),
                b'}' => self.single(RBrace),
                b'[' => self.single(LBracket),
                b']' => self.single(RBracket),
                b'(' => self.single(LParen),
                b')' => self.single(RParen),
                b',' => self.single(Comma),
                b':' => self.single(Colon),
                b'.' => self.single(Dot),
                b'*' => self.single(Star),
                b'>' => self.single(Gt),
                b'=' => self.single(Eq),
                b'-' => self.single(Minus),
                b'<' if self.peek(1) == b'>' => {
                    self.pos += 2;
                    self.push(LtGt, start);
                }
                b'<' => self.single(Lt),
                b if is_ident_start(b) => self.word(start),
                _ => {
                    // Skip one whole UTF-8 character (ASCII here, since bytes >= 0x80 are identifiers).
                    self.pos += 1;
                    let ch = (b as char).escape_default().to_string();
                    self.error(start, &format!("unexpected character `{ch}`"));
                    self.push(Error, start);
                }
            }
        }
        let end = self.src.len();
        self.out.tokens.push(Token { kind: Eof, span: Span::new(end, end) });
    }

    fn single(&mut self, kind: TokenKind) {
        let start = self.pos;
        self.pos += 1;
        self.push(kind, start);
    }

    /// An identifier or a number (`2fa` is an identifier, `-3.5` a number).
    fn word(&mut self, start: usize) {
        while is_ident_start(self.peek(0)) {
            self.pos += 1;
        }
        let digits_start = if self.src[start] == b'-' { start + 1 } else { start };
        let all_digits = self.src[digits_start..self.pos].iter().all(u8::is_ascii_digit);
        if all_digits && self.peek(0) == b'.' && self.peek(1).is_ascii_digit() {
            self.pos += 1;
            while self.peek(0).is_ascii_digit() {
                self.pos += 1;
            }
        }
        let text = &self.src[digits_start..self.pos];
        let is_number =
            !text.is_empty() && text[0].is_ascii_digit() && text.iter().all(|b| b.is_ascii_digit() || *b == b'.');
        self.push(if is_number { TokenKind::Number } else { TokenKind::Ident }, start);
    }

    fn string(&mut self, start: usize) {
        if self.peek(1) == b'\'' && self.peek(2) == b'\'' {
            self.pos += 3;
            loop {
                if self.pos >= self.src.len() {
                    self.error(start, "unclosed `'''` string");
                    break;
                }
                match self.src[self.pos] {
                    b'\\' => self.pos += 2,
                    b'\'' if self.peek(1) == b'\'' && self.peek(2) == b'\'' => {
                        self.pos += 3;
                        break;
                    }
                    _ => self.pos += 1,
                }
            }
            self.pos = self.pos.min(self.src.len());
            self.push(TokenKind::String, start);
        } else {
            self.delimited(start, b'\'', TokenKind::String, false, "unclosed string");
        }
    }

    fn delimited(&mut self, start: usize, close: u8, kind: TokenKind, multiline: bool, message: &str) {
        self.pos += 1;
        loop {
            match self.src.get(self.pos) {
                None => {
                    self.error(start, message);
                    break;
                }
                Some(b'\n') if !multiline => {
                    self.error(start, message);
                    break;
                }
                Some(b'\\') if close != b'`' => self.pos = (self.pos + 2).min(self.src.len()),
                Some(&b) if b == close => {
                    self.pos += 1;
                    break;
                }
                Some(_) => self.pos += 1,
            }
        }
        self.push(kind, start);
    }
}

/// The value of a `'...'`, `'''...'''` or `"..."` token, without quotes and with escapes applied.
/// Multi-line strings lose their common indentation and the line breaks right after `'''` and before the closing `'''`.
pub fn unquote(raw: &str) -> String {
    let (body, triple) = if let Some(rest) = raw.strip_prefix("'''") {
        (rest.strip_suffix("'''").unwrap_or(rest), true)
    } else {
        let quote = raw.chars().next().unwrap_or('\'');
        let rest = &raw[quote.len_utf8().min(raw.len())..];
        (rest.strip_suffix(quote).unwrap_or(rest), false)
    };
    let text = unescape(body);
    if triple { dedent(&text) } else { text }
}

fn unescape(s: &str) -> String {
    if !s.contains('\\') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    out
}

fn dedent(s: &str) -> String {
    let s = s.strip_prefix("\r\n").or_else(|| s.strip_prefix('\n')).unwrap_or(s);
    let lines: Vec<&str> = s.lines().collect();
    let indent =
        lines.iter().filter(|l| !l.trim().is_empty()).map(|l| l.len() - l.trim_start().len()).min().unwrap_or(0);
    let mut out: Vec<&str> =
        lines.iter().map(|l| if l.len() >= indent { &l[indent..] } else { l.trim_start() }).collect();
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::TokenKind::*;
    use super::*;

    fn kinds(src: &str) -> Vec<TokenKind> {
        lex(src).tokens.iter().map(|t| t.kind).collect()
    }

    fn texts(src: &str) -> Vec<&str> {
        lex(src).tokens.iter().filter(|t| t.kind != Eof).map(|t| t.span.text(src)).collect()
    }

    #[test]
    fn column_line() {
        let src = "id varchar(255) [pk, default: -1]";
        assert_eq!(
            kinds(src),
            vec![Ident, Ident, LParen, Number, RParen, LBracket, Ident, Comma, Ident, Colon, Number, RBracket, Eof]
        );
        assert_eq!(texts(src)[10], "-1");
    }

    #[test]
    fn minus_is_an_operator_between_names() {
        assert_eq!(kinds("a.id - b.id"), vec![Ident, Dot, Ident, Minus, Ident, Dot, Ident, Eof]);
        assert_eq!(kinds("a.id -1"), vec![Ident, Dot, Ident, Minus, Number, Eof]);
    }

    #[test]
    fn operators() {
        assert_eq!(kinds("> < <> - = * ."), vec![Gt, Lt, LtGt, Minus, Eq, Star, Dot, Eof]);
    }

    #[test]
    fn numbers_and_identifiers() {
        assert_eq!(kinds("42 3.14 2fa_enabled _id ünïcode"), vec![Number, Number, Ident, Ident, Ident, Eof]);
        assert_eq!(texts("t.1x a.b"), vec!["t", ".", "1x", "a", ".", "b"]);
    }

    #[test]
    fn strings_quotes_and_expressions() {
        let src = r#"'it\'s' "order items" `now()` '''multi
line''' #3b82f6"#;
        assert_eq!(kinds(src), vec![String, QuotedIdent, Expr, String, Color, Eof]);
        assert!(lex(src).diagnostics.is_empty());
    }

    #[test]
    fn comments_are_skipped_and_kept() {
        let src = "a // one\n/* two\n */ b";
        let lexed = lex(src);
        assert_eq!(lexed.tokens.iter().map(|t| t.kind).collect::<Vec<_>>(), vec![Ident, Newline, Ident, Eof]);
        assert_eq!(lexed.comments.len(), 2);
        assert_eq!(lexed.comments[0].text(src), "// one");
    }

    #[test]
    fn semicolon_is_a_line_break() {
        assert_eq!(kinds("a; b"), vec![Ident, Newline, Ident, Eof]);
    }

    #[test]
    fn errors_do_not_stop_lexing() {
        let lexed = lex("a 'open\nb #zz ? c");
        let kinds: Vec<_> = lexed.tokens.iter().map(|t| t.kind).collect();
        assert_eq!(kinds, vec![Ident, String, Newline, Ident, Error, Error, Ident, Eof]);
        assert_eq!(lexed.diagnostics.len(), 3);
        assert!(lexed.diagnostics.iter().all(|d| d.code == "syntax"));
    }

    #[test]
    fn unclosed_block_comment_and_triple_string() {
        assert_eq!(lex("/* never").diagnostics.len(), 1);
        assert_eq!(lex("'''never").diagnostics.len(), 1);
    }

    #[test]
    fn unquote_single_and_escapes() {
        assert_eq!(unquote(r"'it\'s\n'"), "it's\n");
        assert_eq!(unquote(r#""a \"b\"""#), r#"a "b""#);
        assert_eq!(unquote("''"), "");
    }

    #[test]
    fn unquote_triple_dedents() {
        let raw = "'''\n    SELECT *\n      FROM t\n    '''";
        assert_eq!(unquote(raw), "SELECT *\n  FROM t");
        assert_eq!(unquote("'''one line'''"), "one line");
    }
}
