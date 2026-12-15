//! Table positions: the stored layout format, and automatic layouts.
//!
//! Positions are kept apart from the schema text, per diagram, keyed by table id. The main diagram
//! (all tables) uses the key `""`; every `diagram` of the schema uses its name.
//!
//! ```json
//! { "version": 1, "diagrams": { "": { "style": "left_to_right", "tables": { "main.users": { "x": 0, "y": 0 } } } } }
//! ```

pub mod layered;

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::model::{RefKind, Schema, TableKind};
use layered::{Options, Spacing};

/// The key of the main diagram, which shows every table.
pub const MAIN: &str = "";

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Size {
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Style {
    /// Referenced tables on the left, referencing tables (and embedded documents) on the right, folded to fit.
    #[default]
    LeftToRight,
    /// One left-to-right flow along references and lineage; groups and collections with their embeds are stages.
    Pipeline,
    /// As little empty space as possible, related tables close together.
    Compact,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Layout {
    #[serde(default = "version")]
    pub version: u32,
    #[serde(default)]
    pub diagrams: BTreeMap<String, DiagramLayout>,
}

fn version() -> u32 {
    1
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DiagramLayout {
    /// The auto-arrange style last used, applied to tables that have no position yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<Style>,
    #[serde(default)]
    pub tables: BTreeMap<String, Placement>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Placement {
    pub x: f64,
    pub y: f64,
    /// A width set by the user; otherwise the table is as wide as its content.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
}

impl Layout {
    pub fn from_json(json: &str) -> Result<Layout, serde_json::Error> {
        if json.trim().is_empty() {
            return Ok(Layout { version: 1, ..Layout::default() });
        }
        serde_json::from_str(json)
    }

    /// Pretty JSON with sorted keys, so stored layouts diff well.
    pub fn to_json(&self) -> String {
        serde_json::to_string_pretty(self).expect("layout serializes")
    }

    /// Drops positions of tables and diagrams that no longer exist.
    pub fn prune(&mut self, schema: &Schema) {
        self.diagrams.retain(|name, _| name == MAIN || schema.diagrams.iter().any(|d| &d.name == name));
        for (name, d) in self.diagrams.iter_mut() {
            let Some(tables) = diagram_tables(schema, name) else { continue };
            let ids: std::collections::HashSet<&str> = tables.iter().map(|&t| schema.tables[t].id.as_str()).collect();
            d.tables.retain(|id, _| ids.contains(id.as_str()));
        }
    }

    /// Stores positions for `tables` (table indices) in a diagram, keeping widths set earlier.
    pub fn set_positions(&mut self, schema: &Schema, diagram: &str, tables: &[usize], points: &[Point]) {
        let d = self.diagrams.entry(diagram.to_string()).or_default();
        for (&t, p) in tables.iter().zip(points) {
            let entry = d.tables.entry(schema.tables[t].id.clone()).or_default();
            entry.x = p.x.round();
            entry.y = p.y.round();
        }
    }
}

/// The tables shown in a diagram: every table for [`MAIN`], else the members of the named diagram.
pub fn diagram_tables(schema: &Schema, diagram: &str) -> Option<Vec<usize>> {
    if diagram == MAIN {
        return Some((0..schema.tables.len()).collect());
    }
    schema.diagrams.iter().find(|d| d.name == diagram).map(|d| d.tables.clone())
}

/// A size estimate for every table, used until the renderer measures real text.
/// Header 30 px, 20 px per column, about 7 px per character.
pub fn estimate_sizes(schema: &Schema) -> Vec<Size> {
    schema
        .tables
        .iter()
        .map(|t| {
            let title = t.local_name().chars().count() as f64 * 7.5 + 40.0;
            let widest = t
                .columns
                .iter()
                .map(|c| (c.name.chars().count() + c.ty.text.chars().count()) as f64 * 7.0 + 64.0)
                .fold(0.0, f64::max);
            Size { w: title.max(widest).clamp(160.0, 420.0), h: 30.0 + 20.0 * t.columns.len().max(1) as f64 }
        })
        .collect()
}

/// The positions of `tables` in a diagram: stored ones, and for tables without one, a place next to a related
/// table (or a full auto layout when nothing is stored yet).
pub fn resolve(schema: &Schema, layout: &Layout, diagram: &str, tables: &[usize], sizes: &[Size]) -> Vec<Point> {
    let stored = layout.diagrams.get(diagram);
    let existing: HashMap<usize, Point> = tables
        .iter()
        .filter_map(|&t| stored.and_then(|d| d.tables.get(&schema.tables[t].id)).map(|p| (t, Point { x: p.x, y: p.y })))
        .collect();
    let style = stored.and_then(|d| d.style).unwrap_or_default();
    place_new(schema, tables, sizes, &existing, style)
}

/// Group-box padding left around group members, for the renderer's group frames.
pub const GROUP_PADDING: f64 = 28.0;
pub const GROUP_TITLE: f64 = 30.0;

/// Arranges `tables` (table indices) in `style`; returns one point per table, in the same order.
pub fn arrange(schema: &Schema, tables: &[usize], sizes: &[Size], style: Style) -> Vec<Point> {
    let g = Graph::new(schema, tables, sizes);
    let local = match style {
        Style::LeftToRight => g.left_to_right(),
        Style::Pipeline => g.pipeline(),
        Style::Compact => {
            // With a few big blocks the layered layout can be tighter; Compact is whichever is smaller.
            let packed = g.compact();
            let layered = g.left_to_right();
            if g.area(&packed) <= g.area(&layered) { packed } else { layered }
        }
    };
    local.into_iter().map(|p| Point { x: p.x.round(), y: p.y.round() }).collect()
}

/// Clearance kept between an arranged selection and the tables around it.
pub const SUBSET_GAP: f64 = 40.0;
/// How many shift candidates per axis `arrange_subset` weighs; the first free spot found is almost always among the
/// nearest few, and the fallbacks (right of / below everything) are always included.
const SUBSET_CANDIDATES: usize = 80;

type Rect = (f64, f64, f64, f64);

fn overlap(a: Rect, b: Rect) -> bool {
    a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3
}

/// The frame the renderer draws around group members: their bounds plus padding and room for the title.
fn group_frame(members: impl Iterator<Item = Rect>) -> Option<Rect> {
    let mut b: Option<Rect> = None;
    for r in members {
        b = Some(b.map_or(r, |b| (b.0.min(r.0), b.1.min(r.1), b.2.max(r.2), b.3.max(r.3))));
    }
    b.map(|b| (b.0 - GROUP_PADDING, b.1 - GROUP_PADDING - GROUP_TITLE, b.2 + GROUP_PADDING, b.3 + GROUP_PADDING))
}

/// Arranges only `selected` (table indices, a subset of `tables`) in `style` and leaves every other table where it is.
///
/// `current` holds the positions of `tables` (same order); the result has the same shape. The arranged block is anchored
/// at the top-left corner of the selection's current bounding box. When it would overlap a fixed table (or the frame of
/// a group none of whose members is selected), it is shifted right and down by the smallest total distance that clears
/// those tables by [`SUBSET_GAP`]; candidate spots are the edges of the fixed tables, and the spot right of everything
/// always works.
pub fn arrange_subset(
    schema: &Schema,
    tables: &[usize],
    selected: &[usize],
    current: &[Point],
    sizes: &[Size],
    style: Style,
) -> Vec<Point> {
    assert_eq!(tables.len(), current.len(), "one current position per table");
    let chosen: std::collections::HashSet<usize> = selected.iter().copied().collect();
    let sel: Vec<usize> = tables.iter().copied().filter(|t| chosen.contains(t)).collect();
    if sel.is_empty() {
        return current.to_vec();
    }
    let at: HashMap<usize, Point> = tables.iter().copied().zip(current.iter().copied()).collect();
    let rect_of = |t: usize, p: Point| -> Rect { (p.x, p.y, p.x + sizes[t].w, p.y + sizes[t].h) };

    // Where the selection is now, and the block it becomes.
    let anchor = sel.iter().fold((f64::INFINITY, f64::INFINITY), |a, &t| (a.0.min(at[&t].x), a.1.min(at[&t].y)));
    let block = arrange(schema, &sel, sizes, style);
    let min = block.iter().fold((f64::INFINITY, f64::INFINITY), |a, p| (a.0.min(p.x), a.1.min(p.y)));
    let base = (anchor.0 - min.0, anchor.1 - min.1);
    let placed: HashMap<usize, Point> = sel.iter().copied().zip(block.iter().copied()).collect();
    // The block's extent, group frames of the selected groups included, in arranged coordinates.
    let mut extent = sel
        .iter()
        .map(|&t| rect_of(t, placed[&t]))
        .fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, r| {
            (b.0.min(r.0), b.1.min(r.1), b.2.max(r.2), b.3.max(r.3))
        });
    let mut obstacles: Vec<Rect> = Vec::new();
    for g in &schema.groups {
        let selected_members = g.tables.iter().filter(|t| placed.contains_key(t));
        if selected_members.clone().next().is_some() {
            if let Some(f) = group_frame(selected_members.map(|&t| rect_of(t, placed[&t]))) {
                extent = (extent.0.min(f.0), extent.1.min(f.1), extent.2.max(f.2), extent.3.max(f.3));
            }
        } else if let Some(f) = group_frame(g.tables.iter().filter(|t| at.contains_key(t)).map(|&t| rect_of(t, at[&t])))
        {
            obstacles.push((f.0 - SUBSET_GAP, f.1 - SUBSET_GAP, f.2 + SUBSET_GAP, f.3 + SUBSET_GAP));
        }
    }
    for &t in tables.iter().filter(|t| !placed.contains_key(t)) {
        let r = rect_of(t, at[&t]);
        obstacles.push((r.0 - SUBSET_GAP, r.1 - SUBSET_GAP, r.2 + SUBSET_GAP, r.3 + SUBSET_GAP));
    }

    // The block at translation (dx, dy) beyond `base`.
    let moved = |dx: f64, dy: f64| -> Rect {
        (extent.0 + base.0 + dx, extent.1 + base.1 + dy, extent.2 + base.0 + dx, extent.3 + base.1 + dy)
    };
    let free = |dx: f64, dy: f64| {
        let b = moved(dx, dy);
        !obstacles.iter().any(|&o| overlap(b, o))
    };
    let (mut dx, mut dy) = (0.0, 0.0);
    if !free(0.0, 0.0) {
        let home = moved(0.0, 0.0);
        let mut xs = vec![0.0];
        let mut ys = vec![0.0];
        let (mut right, mut bottom) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &o in &obstacles {
            right = right.max(o.2);
            bottom = bottom.max(o.3);
            // The edges of the obstacles the block meets in its row (for x) or its column (for y) can free it.
            if o.1 < home.3 && home.1 < o.3 && o.2 > home.0 {
                xs.push(o.2 - home.0);
            }
            if o.0 < home.2 && home.0 < o.2 && o.3 > home.1 {
                ys.push(o.3 - home.1);
            }
        }
        // Obstacles are inflated by the gap, so these land exactly SUBSET_GAP clear of the table they pass.
        let fallback_x = (right - home.0).max(0.0);
        let fallback_y = (bottom - home.1).max(0.0);
        for (v, fallback) in [(&mut xs, fallback_x), (&mut ys, fallback_y)] {
            v.sort_by(|a, b| a.partial_cmp(b).unwrap());
            v.dedup();
            v.truncate(SUBSET_CANDIDATES);
            if !v.contains(&fallback) {
                v.push(fallback);
            }
        }
        let mut candidates: Vec<(f64, f64)> = xs.iter().flat_map(|&x| ys.iter().map(move |&y| (x, y))).collect();
        candidates.sort_by(|a, b| (a.0 + a.1).partial_cmp(&(b.0 + b.1)).unwrap().then(a.1.partial_cmp(&b.1).unwrap()));
        (dx, dy) = candidates.into_iter().find(|&(x, y)| free(x, y)).unwrap_or((fallback_x, 0.0));
    }
    let shift = (base.0 + dx, base.1 + dy);
    tables
        .iter()
        .zip(current)
        .map(|(t, &p)| match placed.get(t) {
            Some(q) => Point { x: (q.x + shift.0).round(), y: (q.y + shift.1).round() },
            None => p,
        })
        .collect()
}

/// Places tables without a position next to a placed neighbor (or right of everything), never moving placed ones.
pub fn place_new(
    schema: &Schema,
    tables: &[usize],
    sizes: &[Size],
    existing: &HashMap<usize, Point>,
    style: Style,
) -> Vec<Point> {
    if existing.is_empty() {
        return arrange(schema, tables, sizes, style);
    }
    let mut placed: HashMap<usize, Point> = existing.clone();
    let rect = |t: usize, p: Point| (p.x, p.y, p.x + sizes[t].w, p.y + sizes[t].h);
    let mut bounds = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (&t, &p) in existing {
        let r = rect(t, p);
        bounds = (bounds.0.min(r.0), bounds.1.min(r.1), bounds.2.max(r.2), bounds.3.max(r.3));
    }
    let mut fallback_x = bounds.2 + 160.0;
    let in_set: std::collections::HashSet<usize> = tables.iter().copied().collect();
    for &t in tables {
        if placed.contains_key(&t) {
            continue;
        }
        let size = sizes[t];
        let neighbor = schema.refs.iter().find_map(|r| {
            if r.from.table == t && placed.contains_key(&r.to.table) {
                Some(r.to.table)
            } else if r.to.table == t && placed.contains_key(&r.from.table) {
                Some(r.from.table)
            } else {
                None
            }
        });
        let point = match neighbor.filter(|n| in_set.contains(n)) {
            Some(n) => {
                let nr = rect(n, placed[&n]);
                let mut c = Point { x: nr.2 + 110.0, y: nr.1 };
                let free = |c: Point, placed: &HashMap<usize, Point>| {
                    placed.iter().all(|(&o, &op)| {
                        let r = rect(o, op);
                        c.x + size.w <= r.0 - 20.0
                            || c.x >= r.2 + 20.0
                            || c.y + size.h <= r.1 - 20.0
                            || c.y >= r.3 + 20.0
                    })
                };
                for _ in 0..200 {
                    if free(c, &placed) {
                        break;
                    }
                    c.y += 40.0;
                }
                c
            }
            None => {
                let c = Point { x: fallback_x, y: bounds.1 };
                fallback_x += size.w + 60.0;
                c
            }
        };
        placed.insert(t, point);
    }
    tables.iter().map(|t| placed[t]).collect()
}

/// The tables of one diagram as a graph with local indices `0..n`.
struct Graph<'a> {
    sizes: Vec<Size>,
    /// (parent, child): parents are drawn left.
    edges: Vec<(usize, usize)>,
    /// For each node, the top collection it is embedded in (itself when not embedded).
    owner: Vec<usize>,
    /// Groups as lists of nodes, each node in at most one group.
    groups: Vec<Vec<usize>>,
    _schema: &'a Schema,
}

/// A block placed as a whole: positions of its nodes relative to its top-left, and its size.
struct Block {
    nodes: Vec<(usize, Point)>,
    size: Size,
}

impl Block {
    fn boxed(mut self) -> Block {
        for (_, p) in &mut self.nodes {
            p.x += GROUP_PADDING;
            p.y += GROUP_PADDING + GROUP_TITLE;
        }
        self.size = Size { w: self.size.w + 2.0 * GROUP_PADDING, h: self.size.h + 2.0 * GROUP_PADDING + GROUP_TITLE };
        self
    }
}

impl<'a> Graph<'a> {
    fn new(schema: &'a Schema, tables: &[usize], all_sizes: &[Size]) -> Graph<'a> {
        let local: HashMap<usize, usize> = tables.iter().enumerate().map(|(i, &t)| (t, i)).collect();
        let sizes = tables.iter().map(|&t| all_sizes[t]).collect();
        let mut edges = Vec::new();
        let mut embedded_in: HashMap<usize, usize> = HashMap::new();
        for r in &schema.refs {
            let (parent, child) = match r.kind {
                RefKind::Reference => (r.parent().table, r.child().table),
                RefKind::Embedding | RefKind::Lineage => (r.from.table, r.to.table),
            };
            let (Some(&p), Some(&c)) = (local.get(&parent), local.get(&child)) else { continue };
            if p != c {
                edges.push((p, c));
                if r.kind == RefKind::Embedding && schema.tables[child].kind == TableKind::Embed {
                    embedded_in.entry(c).or_insert(p);
                }
            }
        }
        let owner = (0..tables.len())
            .map(|i| {
                let (mut cur, mut steps) = (i, 0);
                while let Some(&p) = embedded_in.get(&cur) {
                    cur = p;
                    steps += 1;
                    if steps > tables.len() {
                        break;
                    }
                }
                cur
            })
            .collect();
        let mut seen = vec![false; tables.len()];
        let groups = schema
            .groups
            .iter()
            .map(|g| {
                g.tables
                    .iter()
                    .filter_map(|t| local.get(t).copied())
                    .filter(|&n| !std::mem::replace(&mut seen[n], true))
                    .collect::<Vec<_>>()
            })
            .filter(|g: &Vec<usize>| !g.is_empty())
            .collect();
        Graph { sizes, edges, owner, groups, _schema: schema }
    }

    fn area(&self, points: &[Point]) -> f64 {
        if points.is_empty() {
            return 0.0;
        }
        let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for (i, p) in points.iter().enumerate() {
            x0 = x0.min(p.x);
            y0 = y0.min(p.y);
            x1 = x1.max(p.x + self.sizes[i].w);
            y1 = y1.max(p.y + self.sizes[i].h);
        }
        (x1 - x0) * (y1 - y0)
    }

    /// Lays out a subset of nodes with the layered algorithm.
    fn layered(&self, nodes: &[usize], spacing: Spacing, options: Options) -> Block {
        let local: HashMap<usize, usize> = nodes.iter().enumerate().map(|(i, &n)| (n, i)).collect();
        let sizes: Vec<Size> = nodes.iter().map(|&n| self.sizes[n]).collect();
        let edges: Vec<(usize, usize)> =
            self.edges.iter().filter_map(|(a, b)| Some((*local.get(a)?, *local.get(b)?))).collect();
        let points = layered::layout(&sizes, &edges, spacing, options);
        let size = layered::extent(points.iter().copied().zip(sizes.iter().copied()));
        Block { nodes: nodes.iter().copied().zip(points).collect(), size }
    }

    /// Places blocks (as units) with the layered algorithm over edges between them.
    fn arrange_blocks(&self, blocks: &[Block], unit_of: &[usize], spacing: Spacing, options: Options) -> Vec<Point> {
        let sizes: Vec<Size> = blocks.iter().map(|b| b.size).collect();
        let edges: Vec<(usize, usize)> =
            self.edges.iter().map(|&(a, b)| (unit_of[a], unit_of[b])).filter(|(a, b)| a != b).collect();
        let origins = layered::layout(&sizes, &edges, spacing, options);
        self.flatten(blocks, &origins)
    }

    fn flatten(&self, blocks: &[Block], origins: &[Point]) -> Vec<Point> {
        let mut out = vec![Point::default(); self.sizes.len()];
        for (b, o) in blocks.iter().zip(origins) {
            for &(n, p) in &b.nodes {
                out[n] = Point { x: o.x + p.x, y: o.y + p.y };
            }
        }
        out
    }

    /// Groups as boxed clusters plus connected components of the ungrouped nodes; returns (clusters, cluster of node).
    fn clusters(&self) -> (Vec<(Vec<usize>, bool)>, Vec<usize>) {
        let n = self.sizes.len();
        let mut cluster_of = vec![usize::MAX; n];
        let mut clusters: Vec<(Vec<usize>, bool)> = Vec::new();
        for g in &self.groups {
            for &m in g {
                cluster_of[m] = clusters.len();
            }
            clusters.push((g.clone(), true));
        }
        // Embedded documents follow their owner into its group.
        for i in 0..n {
            if cluster_of[i] == usize::MAX && cluster_of[self.owner[i]] != usize::MAX {
                cluster_of[i] = cluster_of[self.owner[i]];
                clusters[cluster_of[i]].0.push(i);
            }
        }
        let free: Vec<usize> = (0..n).filter(|&i| cluster_of[i] == usize::MAX).collect();
        let mut root: Vec<usize> = (0..n).collect();
        fn find(root: &mut [usize], mut x: usize) -> usize {
            while root[x] != x {
                root[x] = root[root[x]];
                x = root[x];
            }
            x
        }
        for &(a, b) in &self.edges {
            if cluster_of[a] == usize::MAX && cluster_of[b] == usize::MAX {
                let (ra, rb) = (find(&mut root, a), find(&mut root, b));
                root[ra] = rb;
            }
        }
        let mut by_root: HashMap<usize, usize> = HashMap::new();
        for i in free {
            let r = find(&mut root, i);
            let c = *by_root.entry(r).or_insert_with(|| {
                clusters.push((Vec::new(), false));
                clusters.len() - 1
            });
            clusters[c].0.push(i);
            cluster_of[i] = c;
        }
        (clusters, cluster_of)
    }

    fn left_to_right(&self) -> Vec<Point> {
        let all: Vec<usize> = (0..self.sizes.len()).collect();
        if self.groups.is_empty() {
            let b = self.with_embeds(&all, Spacing::default(), Options::default());
            return self.flatten(&[b], &[Point::default()]);
        }
        let (clusters, cluster_of) = self.clusters();
        let blocks: Vec<Block> = clusters
            .iter()
            .map(|(members, is_group)| {
                let b = self.with_embeds(members, Spacing::default(), Options::default());
                if *is_group { b.boxed() } else { b }
            })
            .collect();
        let spacing = Spacing { horizontal: 160.0, vertical: 60.0, component: 120.0 };
        self.arrange_blocks(&blocks, &cluster_of, spacing, Options::default())
    }

    /// The layered layout of `nodes`, where each collection and the documents embedded in it move as one block
    /// (collection left, embedded documents right of it), so embeds never drift away from their parent.
    fn with_embeds(&self, nodes: &[usize], spacing: Spacing, options: Options) -> Block {
        let in_set: std::collections::HashSet<usize> = nodes.iter().copied().collect();
        let owner = |n: usize| if in_set.contains(&self.owner[n]) { self.owner[n] } else { n };
        if nodes.iter().all(|&n| owner(n) == n) {
            return self.layered(nodes, spacing, options);
        }
        let mut unit_of = vec![usize::MAX; self.sizes.len()];
        let mut members: Vec<Vec<usize>> = Vec::new();
        let mut unit_of_owner: HashMap<usize, usize> = HashMap::new();
        for &n in nodes {
            let u = *unit_of_owner.entry(owner(n)).or_insert_with(|| {
                members.push(Vec::new());
                members.len() - 1
            });
            members[u].push(n);
            unit_of[n] = u;
        }
        let inner = Spacing { horizontal: 50.0, vertical: 20.0, component: 40.0 };
        let blocks: Vec<Block> = members.iter().map(|m| self.layered(m, inner, Options::FLOW)).collect();
        let sizes: Vec<Size> = blocks.iter().map(|b| b.size).collect();
        let edges: Vec<(usize, usize)> = self
            .edges
            .iter()
            .filter(|(a, b)| in_set.contains(a) && in_set.contains(b) && unit_of[*a] != unit_of[*b])
            .map(|&(a, b)| (unit_of[a], unit_of[b]))
            .collect();
        let origins = layered::layout(&sizes, &edges, spacing, options);
        let mut nodes_out = Vec::with_capacity(nodes.len());
        for (b, o) in blocks.iter().zip(&origins) {
            for &(n, p) in &b.nodes {
                nodes_out.push((n, Point { x: o.x + p.x, y: o.y + p.y }));
            }
        }
        let size = layered::extent(nodes_out.iter().map(|&(n, p)| (p, self.sizes[n])));
        Block { nodes: nodes_out, size }
    }

    /// Stages: each group (its tables stacked in lineage order) and each ungrouped table with its embedded documents.
    fn stages(&self) -> (Vec<Block>, Vec<usize>, Vec<bool>) {
        let n = self.sizes.len();
        let mut unit_of = vec![usize::MAX; n];
        let mut blocks = Vec::new();
        let mut is_group = Vec::new();
        let (clusters, _) = self.clusters();
        for (members, group) in clusters.iter().filter(|c| c.1) {
            debug_assert!(*group);
            let inner = self.layered(members, Spacing::default(), Options::FLOW);
            let mut order: Vec<(usize, Point)> = inner.nodes;
            order.sort_by(|a, b| a.1.x.partial_cmp(&b.1.x).unwrap().then(a.1.y.partial_cmp(&b.1.y).unwrap()));
            let mut y = 0.0;
            let mut nodes = Vec::new();
            for (m, _) in order {
                nodes.push((m, Point { x: 0.0, y }));
                y += self.sizes[m].h + Spacing::default().vertical;
                unit_of[m] = blocks.len();
            }
            let size = layered::extent(nodes.iter().map(|&(m, p)| (p, self.sizes[m])));
            blocks.push(Block { nodes, size }.boxed());
            is_group.push(true);
        }
        let mut by_owner: HashMap<usize, usize> = HashMap::new();
        let mut owner_members: Vec<Vec<usize>> = Vec::new();
        for (i, &unit) in unit_of.iter().enumerate() {
            if unit != usize::MAX {
                continue;
            }
            let o = self.owner[i];
            let k = *by_owner.entry(o).or_insert_with(|| {
                owner_members.push(Vec::new());
                owner_members.len() - 1
            });
            owner_members[k].push(i);
        }
        for members in owner_members {
            let spacing = Spacing { horizontal: 50.0, vertical: 20.0, component: 40.0 };
            let b = self.layered(&members, spacing, Options::FLOW);
            for &m in &members {
                unit_of[m] = blocks.len();
            }
            blocks.push(b);
            is_group.push(false);
        }
        (blocks, unit_of, is_group)
    }

    fn pipeline(&self) -> Vec<Point> {
        let (blocks, unit_of, _) = self.stages();
        let spacing = Spacing { horizontal: 180.0, vertical: 50.0, component: 120.0 };
        self.arrange_blocks(&blocks, &unit_of, spacing, Options::FLOW)
    }

    fn compact(&self) -> Vec<Point> {
        let (blocks, unit_of, is_group) = self.stages();
        let u = blocks.len();
        let mut neighbors: Vec<Vec<usize>> = vec![Vec::new(); u];
        for &(a, b) in &self.edges {
            let (ua, ub) = (unit_of[a], unit_of[b]);
            if ua != ub {
                neighbors[ua].push(ub);
                neighbors[ub].push(ua);
            }
        }
        // Each group stays one cluster; ungrouped stages form clusters by connectivity.
        let mut cluster_of = vec![usize::MAX; u];
        let mut clusters: Vec<Vec<usize>> = Vec::new();
        for s in 0..u {
            if cluster_of[s] != usize::MAX {
                continue;
            }
            let c = clusters.len();
            cluster_of[s] = c;
            let mut members = vec![s];
            if !is_group[s] {
                let mut stack = vec![s];
                while let Some(x) = stack.pop() {
                    for &y in &neighbors[x] {
                        if cluster_of[y] == usize::MAX && !is_group[y] {
                            cluster_of[y] = c;
                            members.push(y);
                            stack.push(y);
                        }
                    }
                }
            }
            members.sort_unstable();
            clusters.push(members);
        }
        let mut cluster_blocks: Vec<(Vec<(usize, Point)>, Size)> = Vec::new();
        for members in &clusters {
            let order = related_order(members, &neighbors);
            let items: Vec<Size> = order.iter().map(|&s| blocks[s].size).collect();
            let points = shelf_pack(&items, 40.0, 24.0);
            let size = layered::extent(points.iter().copied().zip(items.iter().copied()));
            cluster_blocks.push((order.into_iter().zip(points).collect(), size));
        }
        // Big clusters first; ties keep the input order.
        let mut idx: Vec<usize> = (0..cluster_blocks.len()).collect();
        idx.sort_by(|&a, &b| {
            let (sa, sb) = (cluster_blocks[a].1, cluster_blocks[b].1);
            (sb.w * sb.h).partial_cmp(&(sa.w * sa.h)).unwrap().then(a.cmp(&b))
        });
        let sizes: Vec<Size> = idx.iter().map(|&c| cluster_blocks[c].1).collect();
        let cluster_origins = shelf_pack(&sizes, 60.0, 50.0);
        let mut origins = vec![Point::default(); u];
        for (k, &c) in idx.iter().enumerate() {
            let o = cluster_origins[k];
            for &(s, p) in &cluster_blocks[c].0 {
                origins[s] = Point { x: o.x + p.x, y: o.y + p.y };
            }
        }
        self.flatten(&blocks, &origins)
    }
}

/// Breadth-first from the most connected item, so related items end up next to each other.
fn related_order(members: &[usize], neighbors: &[Vec<usize>]) -> Vec<usize> {
    let set: std::collections::HashSet<usize> = members.iter().copied().collect();
    let degree: HashMap<usize, usize> =
        members.iter().map(|&m| (m, neighbors[m].iter().filter(|x| set.contains(x)).count())).collect();
    let mut by_degree: Vec<usize> = members.to_vec();
    by_degree.sort_by(|a, b| degree[b].cmp(&degree[a]).then(a.cmp(b)));
    let mut seen = std::collections::HashSet::new();
    let mut order = Vec::with_capacity(members.len());
    for start in by_degree {
        if !seen.insert(start) {
            continue;
        }
        let mut queue = std::collections::VecDeque::from([start]);
        while let Some(n) = queue.pop_front() {
            order.push(n);
            let mut next: Vec<usize> =
                neighbors[n].iter().copied().filter(|x| set.contains(x) && !seen.contains(x)).collect();
            next.sort_by(|a, b| degree[b].cmp(&degree[a]).then(a.cmp(b)));
            for m in next {
                if seen.insert(m) {
                    queue.push_back(m);
                }
            }
        }
    }
    order
}

/// Rows (or columns) of items in order. Tries every shelf length at which wrapping changes, in both directions,
/// and keeps the smallest bounding box, penalizing shapes far from 16:10.
fn shelf_pack(items: &[Size], gap_x: f64, gap_y: f64) -> Vec<Point> {
    let pack = |limit: f64, columns: bool| -> (Vec<Point>, Size) {
        let mut out = Vec::with_capacity(items.len());
        let (mut main, mut cross, mut shelf, mut extent) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
        let (gap_main, gap_cross) = if columns { (gap_y, gap_x) } else { (gap_x, gap_y) };
        for s in items {
            let (len, depth) = if columns { (s.h, s.w) } else { (s.w, s.h) };
            if main > 0.0 && main + len > limit {
                main = 0.0;
                cross += shelf + gap_cross;
                shelf = 0.0;
            }
            out.push(if columns { Point { x: cross, y: main } } else { Point { x: main, y: cross } });
            extent = extent.max(main + len);
            main += len + gap_main;
            shelf = shelf.max(depth);
        }
        let size = if columns { Size { w: cross + shelf, h: extent } } else { Size { w: extent, h: cross + shelf } };
        (out, size)
    };
    let score = |s: Size| {
        if s.w <= 0.0 || s.h <= 0.0 {
            return 0.0;
        }
        let ratio = s.w / s.h;
        s.w * s.h * (ratio / 1.6).max(1.6 / ratio)
    };
    let mut best = pack(f64::INFINITY, false);
    let mut best_score = score(best.1);
    for columns in [false, true] {
        let mut candidates = Vec::with_capacity(items.len());
        let mut acc = 0.0;
        for s in items {
            acc += if columns { s.h } else { s.w };
            candidates.push(acc);
            acc += if columns { gap_y } else { gap_x };
        }
        // Big inputs: a sample of limits is plenty and keeps this near-linear.
        let step = (candidates.len() / 200).max(1);
        for &limit in candidates.iter().step_by(step) {
            let p = pack(limit, columns);
            let sc = score(p.1);
            if sc < best_score {
                best_score = sc;
                best = p;
            }
        }
    }
    best.0
}

#[cfg(test)]
mod tests;
