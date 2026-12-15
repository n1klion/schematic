use super::*;
use crate::parse;

const EXAMPLES: [&str; 3] = [
    include_str!("../../../../spec/examples/shop-postgres.schm"),
    include_str!("../../../../spec/examples/shop-mongo.schm"),
    include_str!("../../../../spec/examples/analytics.schm"),
];

fn overlapping(points: &[Point], sizes: &[Size]) -> Option<(usize, usize)> {
    for i in 0..points.len() {
        for j in i + 1..points.len() {
            let (a, b) = (points[i], points[j]);
            let (sa, sb) = (sizes[i], sizes[j]);
            if a.x < b.x + sb.w && b.x < a.x + sa.w && a.y < b.y + sb.h && b.y < a.y + sa.h {
                return Some((i, j));
            }
        }
    }
    None
}

fn arranged(src: &str, style: Style) -> (Schema, Vec<usize>, Vec<Size>, Vec<Point>) {
    let schema = parse(src);
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = estimate_sizes(&schema);
    let points = arrange(&schema, &tables, &sizes, style);
    (schema, tables, sizes, points)
}

#[test]
fn no_overlaps_in_any_style() {
    for src in EXAMPLES {
        for style in [Style::LeftToRight, Style::Pipeline, Style::Compact] {
            let (schema, tables, sizes, points) = arranged(src, style);
            let local_sizes: Vec<Size> = tables.iter().map(|&t| sizes[t]).collect();
            if let Some((i, j)) = overlapping(&points, &local_sizes) {
                panic!("{style:?}: {} overlaps {}", schema.tables[tables[i]].id, schema.tables[tables[j]].id);
            }
            assert!(points.iter().all(|p| p.x >= 0.0 && p.y >= 0.0 && p.x.fract() == 0.0), "{style:?}");
        }
    }
}

#[test]
fn group_frames_do_not_overlap() {
    for style in [Style::LeftToRight, Style::Pipeline, Style::Compact] {
        let (schema, _, sizes, points) = arranged(EXAMPLES[0], style);
        let frames: Vec<(Point, Size)> = schema
            .groups
            .iter()
            .map(|g| {
                let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
                for &t in &g.tables {
                    x0 = x0.min(points[t].x);
                    y0 = y0.min(points[t].y);
                    x1 = x1.max(points[t].x + sizes[t].w);
                    y1 = y1.max(points[t].y + sizes[t].h);
                }
                let p = Point { x: x0 - GROUP_PADDING, y: y0 - GROUP_PADDING - GROUP_TITLE };
                (p, Size { w: x1 - x0 + 2.0 * GROUP_PADDING, h: y1 - y0 + 2.0 * GROUP_PADDING + GROUP_TITLE })
            })
            .collect();
        let (ps, ss): (Vec<Point>, Vec<Size>) = frames.into_iter().unzip();
        assert_eq!(overlapping(&ps, &ss), None, "{style:?}");
    }
}

#[test]
fn embedded_documents_sit_right_of_their_parent() {
    let (schema, _, _, points) = arranged(EXAMPLES[1], Style::LeftToRight);
    for (i, t) in schema.tables.iter().enumerate() {
        if let Some((owner, _)) = t.owner {
            assert!(points[i].x > points[owner].x, "{} is not right of {}", t.id, schema.tables[owner].id);
        }
    }
}

#[test]
fn referenced_tables_sit_left() {
    let (schema, _, _, points) =
        arranged("postgres db { table a { id int [pk] }\n table b { a_id int [ref: > a.id] } }", Style::LeftToRight);
    assert!(points[0].x < points[1].x, "{:?}", schema.tables);
}

#[test]
fn diagrams_arrange_only_their_tables() {
    let schema = parse(EXAMPLES[1]);
    let tables = diagram_tables(&schema, "Catalog").unwrap();
    assert!(tables.len() < schema.tables.len());
    let points = arrange(&schema, &tables, &estimate_sizes(&schema), Style::Compact);
    assert_eq!(points.len(), tables.len());
    assert!(diagram_tables(&schema, "Nope").is_none());
}

#[test]
fn json_round_trip_and_defaults() {
    let mut layout = Layout::from_json("").unwrap();
    assert_eq!(layout.version, 1);
    let schema = parse(EXAMPLES[0]);
    layout.set_positions(&schema, MAIN, &[0, 1], &[Point { x: 10.4, y: 20.6 }, Point { x: 300.0, y: 0.0 }]);
    layout.diagrams.get_mut(MAIN).unwrap().style = Some(Style::Compact);
    let json = layout.to_json();
    assert!(json.contains("\"shop.customers\""), "{json}");
    assert!(json.contains("\"compact\""));
    assert!(!json.contains("width"));
    let back = Layout::from_json(&json).unwrap();
    assert_eq!(back, layout);
    assert_eq!(back.diagrams[MAIN].tables["shop.customers"].x, 10.0);
    let minimal =
        Layout::from_json(r#"{"diagrams": {"": {"tables": {"a.b": {"x": 1, "y": 2, "width": 300}}}}}"#).unwrap();
    assert_eq!(minimal.diagrams[MAIN].tables["a.b"].width, Some(300.0));
}

#[test]
fn prune_drops_unknown_tables_and_diagrams() {
    let schema = parse(EXAMPLES[1]);
    let mut layout = Layout::from_json(
        r#"{"diagrams": {
            "": {"tables": {"shop.orders": {"x": 0, "y": 0}, "shop.gone": {"x": 0, "y": 0}}},
            "Catalog": {"tables": {"shop.products": {"x": 0, "y": 0}, "shop.orders": {"x": 0, "y": 0}}},
            "Old": {"tables": {}}
        }}"#,
    )
    .unwrap();
    layout.prune(&schema);
    let names: Vec<&str> = layout.diagrams.keys().map(String::as_str).collect();
    assert_eq!(names, vec!["", "Catalog"]);
    assert_eq!(layout.diagrams[MAIN].tables.len(), 1);
    // `orders` is not in the Catalog diagram.
    assert_eq!(layout.diagrams["Catalog"].tables.keys().collect::<Vec<_>>(), vec!["shop.products"]);
}

#[test]
fn resolve_keeps_stored_positions_and_places_new_tables() {
    let schema = parse(EXAMPLES[0]);
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = estimate_sizes(&schema);
    // Everything stored except `coupons` (the last table).
    let full = arrange(&schema, &tables, &sizes, Style::LeftToRight);
    let mut layout = Layout::default();
    let coupons = schema.table_index("shop.coupons").unwrap();
    let known: Vec<usize> = tables.iter().copied().filter(|&t| t != coupons).collect();
    let known_points: Vec<Point> = known.iter().map(|&t| full[t]).collect();
    layout.set_positions(&schema, MAIN, &known, &known_points);
    let resolved = resolve(&schema, &layout, MAIN, &tables, &sizes);
    for &t in &known {
        assert_eq!(resolved[t], full[t]);
    }
    assert_eq!(overlapping(&resolved, &sizes), None);
    // Next to the table it references (orders → coupons): to the right of orders.
    let orders = schema.table_index("shop.orders").unwrap();
    assert!(resolved[coupons].x > resolved[orders].x);
}

#[test]
fn resolve_without_stored_positions_arranges() {
    let schema = parse(EXAMPLES[2]);
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = estimate_sizes(&schema);
    assert_eq!(
        resolve(&schema, &Layout::default(), MAIN, &tables, &sizes),
        arrange(&schema, &tables, &sizes, Style::LeftToRight)
    );
}

#[test]
fn shelf_pack_prefers_wide_shapes() {
    let items = vec![Size { w: 100.0, h: 100.0 }; 16];
    let points = shelf_pack(&items, 10.0, 10.0);
    let extent = layered::extent(points.iter().copied().zip(items.iter().copied()));
    assert!(extent.w >= extent.h, "{extent:?}");
    assert_eq!(overlapping(&points, &items), None);
}

const STYLES: [Style; 3] = [Style::LeftToRight, Style::Pipeline, Style::Compact];

/// A schema of 4 groups (5 tables each, chained inside and across groups) and 9 ungrouped tables with references.
fn grouped_schema() -> String {
    let mut s = String::from("postgres db {\n");
    for i in 0..29usize {
        let parent = if i % 5 == 0 { i.saturating_sub(7) } else { i - 1 };
        let cols = if i == 0 { String::new() } else { format!("    p_id int [ref: > t{parent}.id]\n") };
        s += &format!("  table t{i} {{\n    id int [pk]\n{cols}    a text\n    b text\n  }}\n");
    }
    s += "}\n";
    for g in 0..4 {
        let members: Vec<String> = (0..5).map(|k| format!("t{}", g * 5 + k)).collect();
        s += &format!("group g{g} {{ {} }}\n", members.join(", "));
    }
    s
}

fn frame(g: &crate::model::Group, points: &[Point], sizes: &[Size]) -> (Point, Size) {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for &t in &g.tables {
        x0 = x0.min(points[t].x);
        y0 = y0.min(points[t].y);
        x1 = x1.max(points[t].x + sizes[t].w);
        y1 = y1.max(points[t].y + sizes[t].h);
    }
    (
        Point { x: x0 - GROUP_PADDING, y: y0 - GROUP_PADDING - GROUP_TITLE },
        Size { w: x1 - x0 + 2.0 * GROUP_PADDING, h: y1 - y0 + 2.0 * GROUP_PADDING + GROUP_TITLE },
    )
}

/// Asserts that no group frame overlaps another one or a table that is not its member, and no two tables overlap.
fn assert_clean(schema: &Schema, points: &[Point], sizes: &[Size], what: &str) {
    assert_eq!(overlapping(points, sizes), None, "{what}: tables overlap");
    let frames: Vec<(Point, Size)> = schema.groups.iter().map(|g| frame(g, points, sizes)).collect();
    let (fp, fs): (Vec<Point>, Vec<Size>) = frames.iter().copied().unzip();
    assert_eq!(overlapping(&fp, &fs), None, "{what}: group frames overlap");
    for (g, (p, s)) in schema.groups.iter().zip(&frames) {
        for t in 0..points.len() {
            if g.tables.contains(&t) {
                continue;
            }
            let (q, z) = (points[t], sizes[t]);
            let hit = p.x < q.x + z.w && q.x < p.x + s.w && p.y < q.y + z.h && q.y < p.y + s.h;
            assert!(!hit, "{what}: {} sits inside group {}", schema.tables[t].id, g.name);
        }
    }
}

#[test]
fn groups_stay_contiguous_in_every_style() {
    let src = grouped_schema();
    for style in STYLES {
        for text in [src.as_str(), EXAMPLES[0], EXAMPLES[2]] {
            let (schema, tables, sizes, points) = arranged(text, style);
            assert_eq!(tables.len(), points.len());
            assert_clean(&schema, &points, &sizes, &format!("{style:?}"));
        }
    }
}

#[test]
fn arrange_is_deterministic() {
    let src = grouped_schema();
    for style in STYLES {
        let a = arranged(&src, style).3;
        assert_eq!(a, arranged(&src, style).3, "{style:?}");
        assert_eq!(arranged(EXAMPLES[1], style).3, arranged(EXAMPLES[1], style).3, "{style:?}");
    }
}

fn subset_case(style: Style, selection: &[usize]) -> (Schema, Vec<usize>, Vec<Size>, Vec<Point>, Vec<Point>) {
    let schema = parse(&grouped_schema());
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = estimate_sizes(&schema);
    let current = arrange(&schema, &tables, &sizes, Style::LeftToRight);
    let after = arrange_subset(&schema, &tables, selection, &current, &sizes, style);
    (schema, tables, sizes, current, after)
}

#[test]
fn subset_keeps_other_tables_and_does_not_overlap() {
    // A selection scattered over a group and the ungrouped tables.
    let selection = [2, 3, 12, 20, 21, 25, 28];
    for style in STYLES {
        let (schema, tables, sizes, current, after) = subset_case(style, &selection);
        for &t in &tables {
            if !selection.contains(&t) {
                assert_eq!(after[t], current[t], "{style:?}: {} moved", schema.tables[t].id);
            }
        }
        assert!(selection.iter().any(|&t| after[t] != current[t]), "{style:?}: nothing moved");
        assert_eq!(overlapping(&after, &sizes), None, "{style:?}");
        // The groups the selection does not touch keep their frames clear of the block.
        for g in schema.groups.iter().filter(|g| !g.tables.iter().any(|t| selection.contains(t))) {
            let (p, s) = frame(g, &after, &sizes);
            for &t in selection.iter().filter(|t| !g.tables.contains(t)) {
                let (q, z) = (after[t], sizes[t]);
                assert!(
                    !(p.x < q.x + z.w && q.x < p.x + s.w && p.y < q.y + z.h && q.y < p.y + s.h),
                    "{style:?}: {} is inside group {}",
                    schema.tables[t].id,
                    g.name
                );
            }
        }
    }
}

#[test]
fn subset_block_starts_at_the_selection_corner_when_there_is_room() {
    let schema =
        parse("postgres d { table a { id int }\n table b { id int }\n table c { id int }\n table z { id int } }");
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = vec![Size { w: 100.0, h: 50.0 }; 4];
    // a, b, c are spread out; z sits far away in a corner that stays free.
    let current = vec![
        Point { x: 500.0, y: 300.0 },
        Point { x: 900.0, y: 700.0 },
        Point { x: 700.0, y: 500.0 },
        Point { x: 0.0, y: 0.0 },
    ];
    let after = arrange_subset(&schema, &tables, &[0, 1, 2], &current, &sizes, Style::Compact);
    assert_eq!(after[3], current[3]);
    let min_x = after[..3].iter().map(|p| p.x).fold(f64::MAX, f64::min);
    let min_y = after[..3].iter().map(|p| p.y).fold(f64::MAX, f64::min);
    assert_eq!((min_x, min_y), (500.0, 300.0));
    assert_eq!(overlapping(&after, &sizes), None);
}

#[test]
fn subset_shifts_right_or_down_minimally_past_fixed_tables() {
    let schema = parse("postgres d { table a { id int }\n table b { id int }\n table z { id int } }");
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = vec![Size { w: 100.0, h: 50.0 }; 3];
    // The selection (a, b) starts at (0, 0); the fixed table z sits where the arranged block will go.
    let current = vec![Point { x: 0.0, y: 0.0 }, Point { x: 0.0, y: 200.0 }, Point { x: 60.0, y: 20.0 }];
    let after = arrange_subset(&schema, &tables, &[0, 1], &current, &sizes, Style::LeftToRight);
    assert_eq!(after[2], current[2]);
    assert_eq!(overlapping(&after, &sizes), None);
    let block_min_x = after[0].x.min(after[1].x);
    let block_min_y = after[0].y.min(after[1].y);
    assert!(block_min_x >= 0.0 && block_min_y >= 0.0);
    // Cleared by the gap on at least one axis, and moved no further than needed: either right of z or below it.
    let z = current[2];
    let right = block_min_x >= z.x + 100.0 + SUBSET_GAP;
    let below = block_min_y >= z.y + 50.0 + SUBSET_GAP;
    assert!(right || below, "{after:?}");
    assert!(block_min_x <= z.x + 100.0 + SUBSET_GAP + 1.0 || block_min_y <= z.y + 50.0 + SUBSET_GAP + 1.0, "{after:?}");
}

#[test]
fn subset_with_nothing_selected_changes_nothing() {
    let (_, _, _, current, after) = subset_case(Style::Compact, &[]);
    assert_eq!(current, after);
}

#[test]
fn subset_of_everything_matches_a_full_arrange_up_to_translation() {
    let schema = parse(&grouped_schema());
    let tables = diagram_tables(&schema, MAIN).unwrap();
    let sizes = estimate_sizes(&schema);
    let full = arrange(&schema, &tables, &sizes, Style::Pipeline);
    let after = arrange_subset(&schema, &tables, &tables, &full, &sizes, Style::Pipeline);
    let (dx, dy) = (after[0].x - full[0].x, after[0].y - full[0].y);
    for (a, f) in after.iter().zip(&full) {
        assert_eq!((a.x - f.x, a.y - f.y), (dx, dy));
    }
}
