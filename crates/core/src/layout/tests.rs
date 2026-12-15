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
