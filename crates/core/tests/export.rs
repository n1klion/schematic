//! Golden tests: the output for every example in `spec/examples` is checked in under `tests/export/`.
//! Regenerate after an intended change with `UPDATE_GOLDEN=1 cargo test -p schematic-core --test export`.

use schematic_core::export::{Format, export};

const ROOT: &str = env!("CARGO_MANIFEST_DIR");

/// `(example, format, database)`; the golden file is `<example>[.<database>].<extension>`.
const CASES: &[(&str, Format, Option<&str>)] = &[
    ("shop-postgres", Format::Sql, None),
    ("shop-mongo", Format::Mongoose, None),
    ("analytics", Format::Sql, None),
    ("analytics", Format::Sql, Some("main")),
    ("analytics", Format::Sql, Some("events")),
    ("analytics", Format::Mongoose, None),
];

fn golden_path(example: &str, format: Format, db: Option<&str>) -> String {
    let db = db.map(|d| format!(".{d}")).unwrap_or_default();
    format!("{ROOT}/tests/export/{example}{db}.{}", format.extension())
}

#[test]
fn examples_match_golden_files() {
    let update = std::env::var_os("UPDATE_GOLDEN").is_some();
    let mut failures = Vec::new();
    for &(example, format, db) in CASES {
        let src = std::fs::read_to_string(format!("{ROOT}/../../spec/examples/{example}.schm")).unwrap();
        let schema = schematic_core::parse(&src);
        assert!(schema.diagnostics.is_empty(), "{example} has diagnostics");
        let actual = export(&schema, format, db).unwrap();
        let path = golden_path(example, format, db);
        if update {
            std::fs::write(&path, &actual).unwrap();
            continue;
        }
        let expected = std::fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("missing {path}; run with UPDATE_GOLDEN=1 to create it"));
        if expected != actual {
            failures.push(path);
        }
        // Deterministic: a second run gives the same bytes.
        assert_eq!(actual, export(&schema, format, db).unwrap());
    }
    assert!(failures.is_empty(), "differs from the golden file (UPDATE_GOLDEN=1 to regenerate): {failures:?}");
}

#[test]
fn every_golden_file_has_a_case() {
    let known: Vec<String> = CASES.iter().map(|&(e, f, d)| golden_path(e, f, d)).collect();
    for entry in std::fs::read_dir(format!("{ROOT}/tests/export")).unwrap() {
        let path = entry.unwrap().path().to_string_lossy().into_owned();
        assert!(known.contains(&path), "{path} is not produced by any case");
    }
}
