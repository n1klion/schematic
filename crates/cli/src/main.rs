//! `schematic`: check, format, diff and lay out `.schm` files. Meant for people and agents alike:
//! diagnostics print as `file:line:col: severity[code]: message`, and every command has `--json` where it helps.

use std::io::Read;
use std::process::ExitCode;

use schematic_core::export::{self, Format};
use schematic_core::layout::{self, Layout, Style};
use schematic_core::{Schema, Severity};

const HELP: &str = "\
schematic — tools for Schematic schema files (.schm)

USAGE:
  schematic check FILE... [--json] [--strict]
      Parse and check. Prints `file:line:col: severity[code]: message`.
      Exit 1 on errors (with --strict, on warnings too). --json prints [{file, diagnostics}].
  schematic fmt FILE... [--write | --check]
      Format. Prints the result for one file; --write rewrites files; --check lists unformatted files (exit 1).
  schematic diff OLD NEW [--json]
      Semantic diff: `+ table main.users`, `~ column main.users.email: type varchar → text`, `→` for renames.
  schematic layout FILE [--style left_to_right|pipeline|compact] [--diagram NAME] [--layout LAYOUT.json] [--write]
      Auto-arrange a diagram (default: the main one) and print the layout JSON. With --layout, positions
      are merged into that layout (--write saves it there).
  schematic export FILE --format sql|mongoose [--db NAME] [-o OUT]
      Generate SQL DDL (PostgreSQL and ClickHouse databases) or TypeScript Mongoose schemas (MongoDB databases).
      --db limits the output to one database; -o writes to a file instead of standard output. A schema with errors
      is still exported (what could not be read is left out); its diagnostics go to standard error and the exit
      code is 1.
  schematic model FILE
      Print the parsed model as JSON.
  schematic help

FILE can be `-` for standard input.
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        eprint!("{HELP}");
        return ExitCode::from(2);
    };
    let result = match cmd.as_str() {
        "check" => check(rest),
        "fmt" => fmt(rest),
        "diff" => diff(rest),
        "layout" => layout_cmd(rest),
        "export" => export(rest),
        "model" => model(rest),
        "help" | "--help" | "-h" => {
            print!("{HELP}");
            Ok(ExitCode::SUCCESS)
        }
        other => Err(format!("unknown command `{other}`; run `schematic help`")),
    };
    match result {
        Ok(code) => code,
        Err(e) => {
            eprintln!("schematic: {e}");
            ExitCode::from(2)
        }
    }
}

/// Flags (`--x`, `--x value`) and positional arguments.
struct Args {
    positional: Vec<String>,
    flags: Vec<(String, Option<String>)>,
}

impl Args {
    fn parse(args: &[String], with_value: &[&str], known: &[&str]) -> Result<Args, String> {
        let mut out = Args { positional: Vec::new(), flags: Vec::new() };
        let mut i = 0;
        while i < args.len() {
            let a = &args[i];
            if a.starts_with("--") || a == "-o" {
                let name = if a == "-o" { "output" } else { a.trim_start_matches("--") };
                if with_value.contains(&name) {
                    let v = args.get(i + 1).ok_or_else(|| format!("`{a}` needs a value"))?;
                    out.flags.push((name.to_string(), Some(v.clone())));
                    i += 1;
                } else if known.contains(&name) {
                    out.flags.push((name.to_string(), None));
                } else {
                    return Err(format!("unknown option `{a}`"));
                }
            } else {
                out.positional.push(a.clone());
            }
            i += 1;
        }
        Ok(out)
    }

    fn has(&self, name: &str) -> bool {
        self.flags.iter().any(|(n, _)| n == name)
    }

    fn value(&self, name: &str) -> Option<&str> {
        self.flags.iter().find(|(n, _)| n == name).and_then(|(_, v)| v.as_deref())
    }
}

fn read(path: &str) -> Result<String, String> {
    if path == "-" {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s).map_err(|e| format!("stdin: {e}"))?;
        return Ok(s);
    }
    std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))
}

fn check(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &[], &["json", "strict"])?;
    if a.positional.is_empty() {
        return Err("check: expected at least one FILE".into());
    }
    let mut failed = false;
    let mut json = Vec::new();
    for file in &a.positional {
        let schema = schematic_core::parse(&read(file)?);
        let bad = |s: Severity| s == Severity::Error || a.has("strict");
        failed |= schema.diagnostics.iter().any(|d| bad(d.severity));
        if a.has("json") {
            json.push(serde_json::json!({ "file": file, "diagnostics": schema.diagnostics }));
        } else {
            for d in &schema.diagnostics {
                println!("{file}:{d}");
            }
        }
    }
    if a.has("json") {
        println!("{}", serde_json::to_string_pretty(&json).unwrap());
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

fn fmt(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &[], &["write", "check"])?;
    if a.positional.is_empty() {
        return Err("fmt: expected at least one FILE".into());
    }
    if !a.has("write") && !a.has("check") && a.positional.len() > 1 {
        return Err("fmt: several files need --write or --check".into());
    }
    let mut failed = false;
    for file in &a.positional {
        let src = read(file)?;
        let formatted = match schematic_core::format::format(&src) {
            Ok(f) => f,
            Err(diags) => {
                for d in diags {
                    eprintln!("{file}:{d}");
                }
                failed = true;
                continue;
            }
        };
        if a.has("check") {
            if formatted != src {
                println!("{file}");
                failed = true;
            }
        } else if a.has("write") {
            if formatted != src {
                if file == "-" {
                    return Err("fmt: --write needs a file, not stdin".into());
                }
                std::fs::write(file, formatted).map_err(|e| format!("{file}: {e}"))?;
            }
        } else {
            print!("{formatted}");
        }
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

fn diff(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &[], &["json"])?;
    let [old, new] = a.positional.as_slice() else {
        return Err("diff: expected OLD and NEW".into());
    };
    let d = schematic_core::diff::diff(&schematic_core::parse(&read(old)?), &schematic_core::parse(&read(new)?));
    if a.has("json") {
        println!("{}", serde_json::to_string_pretty(&d).unwrap());
    } else if !d.is_empty() {
        println!("{}", d.summary());
    }
    Ok(ExitCode::SUCCESS)
}

fn layout_cmd(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &["style", "diagram", "layout"], &["write"])?;
    let [file] = a.positional.as_slice() else {
        return Err("layout: expected one FILE".into());
    };
    let style: Style = match a.value("style") {
        None => Style::default(),
        Some(s) => serde_json::from_value(serde_json::Value::String(s.into()))
            .map_err(|_| format!("unknown style `{s}`; expected left_to_right, pipeline or compact"))?,
    };
    let schema: Schema = schematic_core::parse(&read(file)?);
    let diagram = a.value("diagram").unwrap_or(layout::MAIN);
    let tables = layout::diagram_tables(&schema, diagram).ok_or_else(|| {
        let names: Vec<String> = schema.diagrams.iter().map(|d| format!("`{}`", d.name)).collect();
        format!("no diagram `{diagram}`; diagrams: {}", if names.is_empty() { "none".into() } else { names.join(", ") })
    })?;
    let mut stored = match a.value("layout") {
        Some(path) if std::path::Path::new(path).exists() => {
            Layout::from_json(&read(path)?).map_err(|e| format!("{path}: {e}"))?
        }
        _ => Layout::from_json("").unwrap(),
    };
    let points = layout::arrange(&schema, &tables, &layout::estimate_sizes(&schema), style);
    stored.set_positions(&schema, diagram, &tables, &points);
    stored.diagrams.get_mut(diagram).unwrap().style = Some(style);
    stored.prune(&schema);
    let json = stored.to_json();
    match (a.has("write"), a.value("layout")) {
        (true, Some(path)) => std::fs::write(path, json + "\n").map_err(|e| format!("{path}: {e}"))?,
        (true, None) => return Err("layout: --write needs --layout FILE".into()),
        _ => println!("{json}"),
    }
    Ok(ExitCode::SUCCESS)
}

fn model(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &[], &[])?;
    let [file] = a.positional.as_slice() else {
        return Err("model: expected one FILE".into());
    };
    let schema = schematic_core::parse(&read(file)?);
    println!("{}", serde_json::to_string_pretty(&schema).unwrap());
    Ok(ExitCode::SUCCESS)
}

fn export(args: &[String]) -> Result<ExitCode, String> {
    let a = Args::parse(args, &["format", "db", "output"], &[])?;
    let [file] = a.positional.as_slice() else {
        return Err("export: expected one FILE".into());
    };
    let format = match a.value("format") {
        Some(name) => {
            Format::from_name(name).ok_or_else(|| format!("unknown format `{name}`; expected sql or mongoose"))?
        }
        None => return Err("export: --format sql|mongoose is required".into()),
    };
    let schema = schematic_core::parse(&read(file)?);
    let output = export::export(&schema, format, a.value("db")).map_err(|e| format!("export: {e}"))?;
    for d in &schema.diagnostics {
        eprintln!("{file}:{d}");
    }
    match a.value("output") {
        Some(path) => std::fs::write(path, output).map_err(|e| format!("{path}: {e}"))?,
        None => print!("{output}"),
    }
    Ok(if schema.has_errors() { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
