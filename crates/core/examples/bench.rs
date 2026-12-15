//! Generates a large schema and times parsing.
//!
//! ```sh
//! cargo run --release -p schematic-core --example bench -- 2200          # time parsing 2,200 tables
//! cargo run --release -p schematic-core --example bench -- 2200 out.schm # also write the schema
//! ```

use std::fmt::Write;
use std::time::Instant;

/// A deterministic schema with `tables` tables spread over PostgreSQL, MongoDB and ClickHouse,
/// about 25 columns each, relationships inside and across databases, and embedded documents.
fn generate(tables: usize) -> String {
    let mut out = String::new();
    let per_db = tables.div_ceil(3);
    let mut seed = 0x2545_f491_4f6c_dd1du64;
    let mut rand = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let pg_types =
        ["bigint", "integer", "text", "varchar(255)", "timestamptz", "boolean", "numeric(12, 2)", "jsonb", "uuid"];
    let mongo_types = ["String", "Number", "Date", "Boolean", "ObjectId", "String[]", "Decimal128"];
    let ch_types =
        ["UInt64", "String", "DateTime64(3)", "LowCardinality(String)", "Nullable(String)", "Float64", "Array(UInt32)"];

    writeln!(out, "postgres pg {{").unwrap();
    for i in 0..per_db {
        writeln!(out, "  table t{i} [note: 'Table number {i}'] {{\n    id bigserial [pk]").unwrap();
        for c in 0..20 + rand(10) {
            let ty = pg_types[rand(pg_types.len())];
            let nn = if rand(2) == 0 { " [not null]" } else { "" };
            writeln!(out, "    col_{c} {ty}{nn}").unwrap();
        }
        if i > 0 {
            writeln!(out, "    parent_id bigint [ref: > t{}.id]", rand(i)).unwrap();
        }
        writeln!(out, "    indexes {{\n      (col_0, col_1) [unique]\n    }}\n  }}").unwrap();
    }
    writeln!(out, "}}\n\nmongodb mg {{").unwrap();
    for i in 0..per_db {
        writeln!(out, "  collection c{i} {{\n    _id ObjectId [pk]").unwrap();
        for c in 0..15 + rand(10) {
            writeln!(out, "    field{c} {}", mongo_types[rand(mongo_types.len())]).unwrap();
        }
        writeln!(out, "    owner Long [not null, ref: > pg.t{}.id]", rand(per_db)).unwrap();
        writeln!(
            out,
            "    meta {{\n      a String\n      b Number\n      tags {{ name String, weight Double }}\n    }}"
        )
        .unwrap();
        writeln!(out, "  }}").unwrap();
    }
    writeln!(out, "}}\n\nclickhouse ch {{").unwrap();
    for i in 0..tables - 2 * per_db {
        writeln!(out, "  table e{i} [engine: MergeTree, order_by: `(ts, id)`] {{\n    ts DateTime64(3)\n    id UInt64")
            .unwrap();
        for c in 0..20 + rand(10) {
            writeln!(out, "    m{c} {}", ch_types[rand(ch_types.len())]).unwrap();
        }
        writeln!(out, "    user_id UInt64 [ref: > pg.t{}.id]\n  }}", rand(per_db)).unwrap();
    }
    writeln!(out, "}}").unwrap();
    out
}

fn main() {
    let mut args = std::env::args().skip(1);
    let tables: usize = args.next().and_then(|a| a.parse().ok()).unwrap_or(2200);
    let src = generate(tables);
    if let Some(path) = args.next() {
        std::fs::write(&path, &src).unwrap();
    }
    let lines = src.lines().count();
    println!("{tables} tables, {lines} lines, {:.1} MB", src.len() as f64 / 1e6);

    let mut best = f64::MAX;
    let mut schema = schematic_core::parse(&src);
    for _ in 0..10 {
        let start = Instant::now();
        schema = schematic_core::parse(&src);
        best = best.min(start.elapsed().as_secs_f64() * 1000.0);
    }
    let start = Instant::now();
    let tree = schematic_core::syntax::parse(&src);
    let syntax_ms = start.elapsed().as_secs_f64() * 1000.0;
    let columns: usize = schema.tables.iter().map(|t| t.columns.len()).sum();
    println!(
        "parsed {} tables ({} with embeds), {columns} columns, {} refs, {} diagnostics",
        tables,
        schema.tables.len(),
        schema.refs.len(),
        schema.diagnostics.len()
    );
    println!(
        "parse: {best:.1} ms (best of 10), of which syntax tree: {syntax_ms:.1} ms ({} statements)",
        tree.stmts.len()
    );
    let start = Instant::now();
    let formatted = schematic_core::format::format(&src).expect("generated schema has syntax errors");
    let format_ms = start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(schematic_core::format::format(&formatted).unwrap(), formatted, "formatting is not idempotent");
    println!("format: {format_ms:.1} ms");
    let changed = schematic_core::parse(&src.replacen("col_0 ", "col_zero ", 50).replacen("UInt64", "UInt32", 30));
    let start = Instant::now();
    let d = schematic_core::diff::diff(&schema, &changed);
    println!("diff: {:.1} ms ({} changes)", start.elapsed().as_secs_f64() * 1000.0, d.changes.len());
    let tables: Vec<usize> = (0..schema.tables.len()).collect();
    let sizes = schematic_core::layout::estimate_sizes(&schema);
    use schematic_core::layout::{Style, arrange, arrange_subset};
    let styles = [Style::LeftToRight, Style::Pipeline, Style::Compact];
    for style in styles {
        let start = Instant::now();
        let points = arrange(&schema, &tables, &sizes, style);
        println!("arrange {style:?}: {:.0} ms", start.elapsed().as_secs_f64() * 1000.0);
        assert_no_overlaps(&schema, &points, &sizes, &format!("{style:?}"));
    }

    // Groups of 8 tables over the first third of the tables (the first database's tables, named `pg.tN`).
    let mut grouped_src = src.clone();
    let per_db = tables.len().div_ceil(3).min(schema.tables.len());
    for g in 0..per_db / 8 {
        let members: Vec<String> = (g * 8..g * 8 + 8).map(|i| format!("pg.t{i}")).collect();
        writeln!(grouped_src, "group g{g} {{ {} }}", members.join(", ")).unwrap();
    }
    let grouped = schematic_core::parse(&grouped_src);
    let grouped_tables: Vec<usize> = (0..grouped.tables.len()).collect();
    let grouped_sizes = schematic_core::layout::estimate_sizes(&grouped);
    println!("{} groups", grouped.groups.len());
    for style in styles {
        let start = Instant::now();
        let points = arrange(&grouped, &grouped_tables, &grouped_sizes, style);
        println!("arrange with groups {style:?}: {:.0} ms", start.elapsed().as_secs_f64() * 1000.0);
        assert_no_overlaps(&grouped, &points, &grouped_sizes, &format!("grouped {style:?}"));
    }

    // Arrange only a selection (every 10th table, then 200 neighbors) in a diagram laid out already.
    let current = arrange(&schema, &tables, &sizes, Style::LeftToRight);
    let scattered: Vec<usize> = tables.iter().copied().step_by(10).collect();
    let block: Vec<usize> = tables.iter().copied().take(200).collect();
    for (name, selection) in [("every 10th table", &scattered), ("first 200 tables", &block)] {
        for style in styles {
            let start = Instant::now();
            let points = arrange_subset(&schema, &tables, selection, &current, &sizes, style);
            println!(
                "arrange selection ({name}, {} tables) {style:?}: {:.0} ms",
                selection.len(),
                start.elapsed().as_secs_f64() * 1000.0
            );
            assert_no_overlaps(&schema, &points, &sizes, &format!("selection {style:?}"));
        }
    }
    for d in schema.diagnostics.iter().take(5) {
        println!("  {d}");
    }
}

/// Sweeps by x to find overlapping tables without comparing every pair.
fn assert_no_overlaps(
    schema: &schematic_core::Schema,
    points: &[schematic_core::layout::Point],
    sizes: &[schematic_core::layout::Size],
    what: &str,
) {
    let mut order: Vec<usize> = (0..points.len()).collect();
    order.sort_by(|&a, &b| points[a].x.partial_cmp(&points[b].x).unwrap());
    for (k, &i) in order.iter().enumerate() {
        for &j in &order[k + 1..] {
            if points[j].x >= points[i].x + sizes[i].w {
                break;
            }
            let (a, b) = (points[i], points[j]);
            assert!(
                !(a.y < b.y + sizes[j].h && b.y < a.y + sizes[i].h),
                "{what}: {} overlaps {}",
                schema.tables[i].id,
                schema.tables[j].id
            );
        }
    }
}
