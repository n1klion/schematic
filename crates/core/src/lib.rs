//! Schematic core: the schema language (lexer, syntax tree, model) and everything built on the model.
//!
//! ```
//! let schema = schematic_core::parse("postgres main { table users { id bigserial [pk] } }");
//! assert!(schema.diagnostics.is_empty());
//! assert_eq!(schema.tables[0].id, "main.users");
//! ```

mod check;
pub mod diff;
pub mod export;
pub mod format;
pub mod layout;
pub mod lexer;
mod lower;
pub mod model;
mod resolve;
pub mod span;
pub mod syntax;

pub use model::*;
pub use span::{Diagnostic, LineIndex, Severity, Span};

/// Version of this crate (the workspace version).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Parses a `.schm` file into a model. Never fails: problems are listed in `Schema::diagnostics`,
/// sorted by position, and everything that could be read is in the model.
pub fn parse(src: &str) -> Schema {
    let tree = syntax::parse(src);
    let mut l = lower::Lowerer::new(src, tree.diagnostics);
    l.file(&tree.stmts);
    l.resolve();
    let mut schema = std::mem::take(&mut l.schema);
    let mut diags = std::mem::take(&mut l.diags);
    check::run(&schema, &mut diags);
    span::finish_diagnostics(src, &mut diags);
    schema.diagnostics = diags;
    schema
}
