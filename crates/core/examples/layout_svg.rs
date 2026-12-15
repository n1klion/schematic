//! Draws an auto layout as SVG, to eyeball layouts while working on them.
//!
//! ```sh
//! cargo run -p schematic-core --example layout_svg -- spec/examples/shop-mongo.schm compact out.svg [diagram]
//! ```

use std::fmt::Write;

use schematic_core::RefKind;
use schematic_core::layout::{self, Style};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [file, style, out, rest @ ..] = args.as_slice() else {
        eprintln!("usage: layout_svg FILE left_to_right|pipeline|compact OUT.svg [DIAGRAM]");
        std::process::exit(2);
    };
    let style = match style.as_str() {
        "pipeline" => Style::Pipeline,
        "compact" => Style::Compact,
        _ => Style::LeftToRight,
    };
    let src = std::fs::read_to_string(file).unwrap();
    let schema = schematic_core::parse(&src);
    let diagram = rest.first().map_or(layout::MAIN, String::as_str);
    let tables = layout::diagram_tables(&schema, diagram).expect("no such diagram");
    let sizes = layout::estimate_sizes(&schema);
    let points = layout::arrange(&schema, &tables, &sizes, style);
    let pos: std::collections::HashMap<usize, (f64, f64)> =
        tables.iter().zip(&points).map(|(&t, p)| (t, (p.x, p.y))).collect();

    let (mut w, mut h) = (0.0f64, 0.0f64);
    for (&t, &(x, y)) in &pos {
        w = w.max(x + sizes[t].w);
        h = h.max(y + sizes[t].h);
    }
    let pad = 40.0;
    let mut svg = String::new();
    writeln!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="{} {} {} {}" font-family="Helvetica" font-size="12">"##,
        w + 2.0 * pad,
        h + 2.0 * pad,
        -pad,
        -pad,
        w + 2.0 * pad,
        h + 2.0 * pad
    )
    .unwrap();
    writeln!(svg, r##"<rect x="{}" y="{}" width="100%" height="100%" fill="white"/>"##, -pad, -pad).unwrap();
    for g in &schema.groups {
        let members: Vec<usize> = g.tables.iter().copied().filter(|t| pos.contains_key(t)).collect();
        if members.is_empty() {
            continue;
        }
        let x0 = members.iter().map(|t| pos[t].0).fold(f64::MAX, f64::min) - layout::GROUP_PADDING;
        let y0 =
            members.iter().map(|t| pos[t].1).fold(f64::MAX, f64::min) - layout::GROUP_PADDING - layout::GROUP_TITLE;
        let x1 = members.iter().map(|&t| pos[&t].0 + sizes[t].w).fold(f64::MIN, f64::max) + layout::GROUP_PADDING;
        let y1 = members.iter().map(|&t| pos[&t].1 + sizes[t].h).fold(f64::MIN, f64::max) + layout::GROUP_PADDING;
        let color = g.color.as_deref().unwrap_or("#888");
        writeln!(svg, r##"<rect x="{x0}" y="{y0}" width="{}" height="{}" rx="10" fill="{color}" fill-opacity="0.08" stroke="{color}"/>"##, x1 - x0, y1 - y0).unwrap();
        writeln!(
            svg,
            r##"<text x="{}" y="{}" fill="{color}" font-weight="bold">{}</text>"##,
            x0 + 12.0,
            y0 + 20.0,
            g.name
        )
        .unwrap();
    }
    for r in &schema.refs {
        let (Some(&a), Some(&b)) = (pos.get(&r.from.table), pos.get(&r.to.table)) else { continue };
        let (sa, sb) = (sizes[r.from.table], sizes[r.to.table]);
        let (ax, bx) = if a.0 < b.0 { (a.0 + sa.w, b.0) } else { (a.0, b.0 + sb.w) };
        let (ay, by) = (a.1 + 15.0, b.1 + 15.0);
        let dash = match r.kind {
            RefKind::Reference if r.cross_database => r##" stroke-dasharray="2 3""##,
            RefKind::Reference => "",
            RefKind::Embedding => r##" stroke-dasharray="6 4""##,
            RefKind::Lineage => r##" stroke-dasharray="10 3 2 3""##,
        };
        let color = if r.cross_database { "#d6409f" } else { "#999" };
        writeln!(
            svg,
            r##"<path d="M{ax},{ay} C{},{ay} {},{by} {bx},{by}" fill="none" stroke="{color}"{dash}/>"##,
            (ax + bx) / 2.0,
            (ax + bx) / 2.0
        )
        .unwrap();
    }
    for (&t, &(x, y)) in &pos {
        let table = &schema.tables[t];
        let s = sizes[t];
        let fill = table.color.as_deref().unwrap_or(if table.owner.is_some() { "#bbb" } else { "#3b4a5a" });
        writeln!(
            svg,
            r##"<rect x="{x}" y="{y}" width="{}" height="{}" rx="6" fill="#fafafa" stroke="#999"/>"##,
            s.w, s.h
        )
        .unwrap();
        writeln!(svg, r##"<rect x="{x}" y="{y}" width="{}" height="26" rx="6" fill="{fill}"/>"##, s.w).unwrap();
        writeln!(
            svg,
            r##"<text x="{}" y="{}" fill="white" font-weight="bold">{}</text>"##,
            x + 8.0,
            y + 18.0,
            table.local_name()
        )
        .unwrap();
        for (i, c) in table.columns.iter().enumerate() {
            let cy = y + 30.0 + 20.0 * i as f64 + 14.0;
            writeln!(
                svg,
                r##"<text x="{}" y="{cy}" fill="{}">{}</text>"##,
                x + 8.0,
                if c.pk { "#b8860b" } else { "#333" },
                c.name
            )
            .unwrap();
            writeln!(
                svg,
                r##"<text x="{}" y="{cy}" fill="#888" text-anchor="end">{}</text>"##,
                x + s.w - 8.0,
                c.ty.text.replace('<', "&lt;")
            )
            .unwrap();
        }
    }
    svg.push_str("</svg>\n");
    std::fs::write(out, svg).unwrap();
    println!("{} tables, {:.0}×{:.0} → {out}", tables.len(), w, h);
}
