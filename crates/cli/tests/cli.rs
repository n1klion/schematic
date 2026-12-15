use std::io::Write;
use std::process::{Command, Output, Stdio};

fn run(args: &[&str], stdin: Option<&str>) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_schematic"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(input) = stdin {
        child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
    }
    child.wait_with_output().unwrap()
}

fn stdout(o: &Output) -> String {
    String::from_utf8(o.stdout.clone()).unwrap()
}

fn temp(name: &str, content: &str) -> String {
    let dir = std::env::temp_dir().join(format!("schematic-cli-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, content).unwrap();
    path.display().to_string()
}

const EXAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/examples/shop-mongo.schm");

#[test]
fn check_reports_and_exits() {
    let o = run(&["check", EXAMPLE], None);
    assert!(o.status.success());
    assert_eq!(stdout(&o), "");

    let o = run(&["check", "-"], Some("postgres db {\n  table t {\n    a\n  }\n}\n"));
    assert_eq!(o.status.code(), Some(1));
    assert_eq!(stdout(&o), "-:3:5: error[missing-type]: column `a` has no type\n");

    // Warnings pass unless --strict.
    let warn = "postgres db { table t { a strng } }";
    assert!(run(&["check", "-"], Some(warn)).status.success());
    assert_eq!(run(&["check", "--strict", "-"], Some(warn)).status.code(), Some(1));

    let o = run(&["check", "--json", "-"], Some(warn));
    let v: serde_json::Value = serde_json::from_str(&stdout(&o)).unwrap();
    assert_eq!(v[0]["diagnostics"][0]["code"], "unknown-type");
}

#[test]
fn fmt_prints_checks_and_writes() {
    let messy = "postgres db{table t{a int[pk]}}";
    let o = run(&["fmt", "-"], Some(messy));
    assert_eq!(stdout(&o), "postgres db {\n  table t { a int [pk] }\n}\n");

    let path = temp("messy.schm", messy);
    let o = run(&["fmt", "--check", &path], None);
    assert_eq!(o.status.code(), Some(1));
    assert_eq!(stdout(&o).trim(), path);
    assert!(run(&["fmt", "--write", &path], None).status.success());
    assert!(run(&["fmt", "--check", &path], None).status.success());

    let o = run(&["fmt", "-"], Some("postgres db { table t { a int [pk }"));
    assert_eq!(o.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&o.stderr).contains("error[syntax]"));
}

#[test]
fn diff_summary_and_json() {
    let old = temp("old.schm", "postgres d { table t { a int } }");
    let new = temp("new.schm", "postgres d { table t { a text\n b int } }");
    let o = run(&["diff", &old, &new], None);
    assert_eq!(stdout(&o), "~ column d.t.a: type int → text\n+ column d.t.b\n");
    let o = run(&["diff", "--json", &old, &new], None);
    let v: serde_json::Value = serde_json::from_str(&stdout(&o)).unwrap();
    assert_eq!(v["changes"].as_array().unwrap().len(), 2);
}

#[test]
fn layout_prints_and_merges() {
    let o = run(&["layout", EXAMPLE, "--style", "compact"], None);
    assert!(o.status.success());
    let v: serde_json::Value = serde_json::from_str(&stdout(&o)).unwrap();
    assert_eq!(v["diagrams"][""]["style"], "compact");
    assert_eq!(v["diagrams"][""]["tables"].as_object().unwrap().len(), 10);

    let path = temp("layout.json", r#"{"diagrams": {"": {"tables": {"shop.gone": {"x": 1, "y": 2}}}}}"#);
    assert!(run(&["layout", EXAMPLE, "--diagram", "Catalog", "--layout", &path, "--write"], None).status.success());
    let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert!(saved["diagrams"]["Catalog"]["tables"]["shop.products"].is_object());
    // Pruned: the table no longer exists.
    assert!(saved["diagrams"][""]["tables"].get("shop.gone").is_none());

    let o = run(&["layout", EXAMPLE, "--diagram", "Nope"], None);
    assert_eq!(o.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&o.stderr).contains("diagrams: `Catalog`, `Checkout`"));
}

#[test]
fn usage_errors() {
    assert_eq!(run(&[], None).status.code(), Some(2));
    assert_eq!(run(&["frobnicate"], None).status.code(), Some(2));
    assert_eq!(run(&["check", "--nope", "x"], None).status.code(), Some(2));
    assert!(run(&["help"], None).status.success());
    let o = run(&["model", "-"], Some("postgres d { table t { a int } }"));
    let v: serde_json::Value = serde_json::from_str(&stdout(&o)).unwrap();
    assert_eq!(v["tables"][0]["id"], "d.t");
}
