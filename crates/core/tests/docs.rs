//! Every ```schm block in the documentation must parse without diagnostics.

fn check(path: &str) -> usize {
    let full = format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&full).unwrap();
    let mut count = 0;
    let mut rest = text.as_str();
    while let Some(start) = rest.find("```schm\n") {
        let body = &rest[start + 8..];
        let end = body.find("\n```").expect("unclosed code block");
        let block = &body[..end];
        let line = text[..text.len() - rest.len() + start].lines().count() + 2;
        let schema = schematic_core::parse(block);
        let diags: Vec<String> = schema.diagnostics.iter().map(|d| d.to_string()).collect();
        assert!(diags.is_empty(), "{path}: block at line {line}:\n{}", diags.join("\n"));
        count += 1;
        rest = &body[end..];
    }
    count
}

#[test]
fn agent_guide_examples_are_valid() {
    assert!(check("docs/writing-schemas.md") >= 7);
}

#[test]
fn spec_examples_are_valid() {
    assert!(check("spec/language.md") >= 1);
}

#[test]
fn llms_full_examples_are_valid() {
    // One example each for PostgreSQL, MongoDB, ClickHouse and the cross-database one.
    assert!(check("docs/llms-full.md") >= 4);
}
