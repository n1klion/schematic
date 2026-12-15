//! Layered (Sugiyama-style) layout of a generic graph: parents go left, children right. Each connected
//! component is laid out on its own and the components are shelf-packed. Ported from dbgram/mongogram.

use super::{Point, Size};

#[derive(Clone, Copy, Debug)]
pub struct Spacing {
    pub horizontal: f64,
    pub vertical: f64,
    pub component: f64,
}

impl Default for Spacing {
    fn default() -> Self {
        Spacing { horizontal: 110.0, vertical: 36.0, component: 90.0 }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
    /// Split very tall layers into several columns.
    pub split_tall_layers: bool,
    /// Wrap a long chain of columns into stacked bands.
    pub wrap_bands: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options { split_tall_layers: true, wrap_bands: true }
    }
}

impl Options {
    pub const FLOW: Options = Options { split_tall_layers: false, wrap_bands: false };
}

/// Top-left corners for nodes `0..sizes.len()`. `edges` are `(parent, child)` pairs.
pub fn layout(sizes: &[Size], edges: &[(usize, usize)], spacing: Spacing, options: Options) -> Vec<Point> {
    let n = sizes.len();
    let mut out = vec![Point::default(); n];
    if n == 0 {
        return out;
    }
    let mut seen = std::collections::HashSet::new();
    let pairs: Vec<(usize, usize)> =
        edges.iter().copied().filter(|&(a, b)| a != b && a < n && b < n && seen.insert((a, b))).collect();

    // Connected components (union-find).
    let mut root: Vec<usize> = (0..n).collect();
    fn find(root: &mut [usize], mut x: usize) -> usize {
        while root[x] != x {
            root[x] = root[root[x]];
            x = root[x];
        }
        x
    }
    for &(a, b) in &pairs {
        let (ra, rb) = (find(&mut root, a), find(&mut root, b));
        root[ra] = rb;
    }
    let mut by_root: Vec<Vec<usize>> = vec![Vec::new(); n];
    for i in 0..n {
        let r = find(&mut root, i);
        by_root[r].push(i);
    }
    let mut comp_of = vec![0usize; n];
    let components: Vec<Vec<usize>> = by_root.into_iter().filter(|m| !m.is_empty()).collect();
    for (ci, m) in components.iter().enumerate() {
        for &i in m {
            comp_of[i] = ci;
        }
    }
    let mut comp_edges: Vec<Vec<(usize, usize)>> = vec![Vec::new(); components.len()];
    for &(a, b) in &pairs {
        comp_edges[comp_of[a]].push((a, b));
    }

    struct Placed {
        members: Vec<usize>,
        positions: Vec<(usize, Point)>,
        size: Size,
    }
    let mut placed: Vec<Placed> = components
        .into_iter()
        .zip(comp_edges)
        .map(|(members, edges)| {
            let positions = component(&members, &edges, sizes, spacing, options);
            let size = extent(positions.iter().map(|&(i, p)| (p, sizes[i])));
            Placed { members, positions, size }
        })
        .collect();
    // Biggest components first, then by source order so the result is stable.
    placed.sort_by(|a, b| b.members.len().cmp(&a.members.len()).then(a.members[0].cmp(&b.members[0])));
    let total_area: f64 = placed.iter().map(|c| (c.size.w + spacing.component) * (c.size.h + spacing.component)).sum();
    let widest = placed.iter().map(|c| c.size.w).fold(0.0, f64::max);
    let row_limit = widest.max((total_area * 1.6).sqrt());

    let (mut x, mut y, mut row_h) = (0.0, 0.0, 0.0f64);
    for c in &placed {
        if x > 0.0 && x + c.size.w > row_limit {
            x = 0.0;
            y += row_h + spacing.component;
            row_h = 0.0;
        }
        for &(i, p) in &c.positions {
            out[i] = Point { x: x + p.x, y: y + p.y };
        }
        x += c.size.w + spacing.component;
        row_h = row_h.max(c.size.h);
    }
    out
}

/// The bounding size of rectangles placed at non-negative positions.
pub(crate) fn extent(rects: impl Iterator<Item = (Point, Size)>) -> Size {
    let (mut w, mut h) = (0.0f64, 0.0f64);
    for (p, s) in rects {
        w = w.max(p.x + s.w);
        h = h.max(p.y + s.h);
    }
    Size { w, h }
}

fn component(
    members: &[usize],
    edges: &[(usize, usize)],
    sizes: &[Size],
    spacing: Spacing,
    options: Options,
) -> Vec<(usize, Point)> {
    if members.len() == 1 {
        return vec![(members[0], Point::default())];
    }
    // Local indices 0..m.
    let m = members.len();
    let local: std::collections::HashMap<usize, usize> = members.iter().enumerate().map(|(i, &g)| (g, i)).collect();
    let size = |i: usize| sizes[members[i]];
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); m];
    let mut neighbors: Vec<Vec<usize>> = vec![Vec::new(); m];
    for &(a, b) in edges {
        let (a, b) = (local[&a], local[&b]);
        children[a].push(b);
        neighbors[a].push(b);
        neighbors[b].push(a);
    }

    // Break cycles: drop DFS back edges for layering. Hubs (most children) start, so they anchor the left.
    let mut state = vec![0u8; m]; // 1 = on stack, 2 = done
    let mut dag: Vec<Vec<usize>> = vec![Vec::new(); m];
    let mut starts: Vec<usize> = (0..m).collect();
    starts.sort_by(|&a, &b| children[b].len().cmp(&children[a].len()).then(a.cmp(&b)));
    for &s in &starts {
        if state[s] != 0 {
            continue;
        }
        // Iterative DFS: (node, next child index).
        let mut stack = vec![(s, 0usize)];
        state[s] = 1;
        while let Some(&mut (node, ref mut k)) = stack.last_mut() {
            if *k < children[node].len() {
                let c = children[node][*k];
                *k += 1;
                if state[c] == 1 {
                    continue;
                }
                dag[node].push(c);
                if state[c] == 0 {
                    state[c] = 1;
                    stack.push((c, 0));
                }
            } else {
                state[node] = 2;
                stack.pop();
            }
        }
    }
    let mut parents: Vec<Vec<usize>> = vec![Vec::new(); m];
    for (a, cs) in dag.iter().enumerate() {
        for &c in cs {
            parents[c].push(a);
        }
    }

    // Longest-path layering in topological order.
    let mut indegree: Vec<usize> = parents.iter().map(Vec::len).collect();
    let mut queue: std::collections::VecDeque<usize> = (0..m).filter(|&i| indegree[i] == 0).collect();
    let mut topo = Vec::with_capacity(m);
    let mut layer = vec![0usize; m];
    while let Some(n) = queue.pop_front() {
        topo.push(n);
        for &c in &dag[n] {
            layer[c] = layer[c].max(layer[n] + 1);
            indegree[c] -= 1;
            if indegree[c] == 0 {
                queue.push_back(c);
            }
        }
    }
    // Pull pure parents right, next to their nearest child.
    for &n in topo.iter().rev() {
        if parents[n].is_empty()
            && let Some(min_child) = dag[n].iter().map(|&c| layer[c]).min()
            && min_child >= 1
            && min_child - 1 > layer[n]
        {
            layer[n] = min_child - 1;
        }
    }
    let layer_count = layer.iter().max().copied().unwrap_or(0) + 1;
    let mut layers: Vec<Vec<usize>> = vec![Vec::new(); layer_count];
    for n in 0..m {
        layers[layer[n]].push(n);
    }

    // Crossing reduction: barycenter sweeps over normalized positions of neighbors.
    let mut order = vec![0.0f64; m];
    let renumber = |l: &[usize], order: &mut [f64]| {
        let d = (l.len().max(2) - 1) as f64;
        for (k, &n) in l.iter().enumerate() {
            order[n] = k as f64 / d;
        }
    };
    for l in &layers {
        renumber(l, &mut order);
    }
    for sweep in 0..8 {
        let range: Vec<usize> =
            if sweep % 2 == 0 { (0..layer_count).collect() } else { (0..layer_count).rev().collect() };
        for li in range {
            let current = std::mem::take(&mut layers[li]);
            let keys: Vec<f64> = current
                .iter()
                .map(|&n| {
                    let side: Vec<usize> = neighbors[n]
                        .iter()
                        .copied()
                        .filter(|&x| if sweep % 2 == 0 { layer[x] < li } else { layer[x] > li })
                        .collect();
                    let used: Vec<usize> = if side.is_empty() {
                        neighbors[n].iter().copied().filter(|&x| layer[x] != li).collect()
                    } else {
                        side
                    };
                    if used.is_empty() {
                        order[n]
                    } else {
                        used.iter().map(|&x| order[x]).sum::<f64>() / used.len() as f64
                    }
                })
                .collect();
            let mut idx: Vec<usize> = (0..current.len()).collect();
            idx.sort_by(|&a, &b| keys[a].partial_cmp(&keys[b]).unwrap().then(a.cmp(&b)));
            layers[li] = idx.into_iter().map(|i| current[i]).collect();
            renumber(&layers[li], &mut order);
        }
    }

    // Split very tall layers into several columns so the result stays roughly 16:10.
    let area: f64 = (0..m).map(|i| (size(i).w + spacing.horizontal) * (size(i).h + spacing.vertical)).sum();
    let tallest = (0..m).map(|i| size(i).h).fold(0.0, f64::max);
    // Never split a column only a few tables tall: its edges would cross the extra column.
    let target_height = (tallest * 2.5).max((area * 10.0 / 16.0).sqrt());
    let mut columns: Vec<Vec<usize>> = Vec::new();
    for l in &layers {
        let height: f64 = l.iter().map(|&n| size(n).h + spacing.vertical).sum();
        let parts = if options.split_tall_layers { ((height / target_height).ceil() as usize).max(1) } else { 1 };
        if parts == 1 {
            columns.push(l.clone());
            continue;
        }
        let per = height / parts as f64;
        let (mut col, mut acc) = (Vec::new(), 0.0);
        for &n in l {
            let h = size(n).h + spacing.vertical;
            if !col.is_empty() && acc + h / 2.0 > per {
                columns.push(std::mem::take(&mut col));
                acc = 0.0;
            }
            col.push(n);
            acc += h;
        }
        if !col.is_empty() {
            columns.push(col);
        }
    }

    // X: one column after another.
    let mut x = vec![0.0f64; m];
    let mut cursor = 0.0;
    let col_widths: Vec<f64> = columns.iter().map(|c| c.iter().map(|&n| size(n).w).fold(0.0, f64::max)).collect();
    for (ci, col) in columns.iter().enumerate() {
        for &n in col {
            x[n] = cursor;
        }
        cursor += col_widths[ci] + spacing.horizontal;
    }

    // Y: start stacked, then move nodes toward the mean of their neighbors, keeping order and spacing.
    let mut y = vec![0.0f64; m];
    let mut column_of = vec![0usize; m];
    for (ci, col) in columns.iter().enumerate() {
        let mut acc = 0.0;
        for &n in col {
            y[n] = acc;
            acc += size(n).h + spacing.vertical;
            column_of[n] = ci;
        }
    }
    for iteration in 0..12 {
        let range: Vec<usize> =
            if iteration % 2 == 0 { (0..columns.len()).collect() } else { (0..columns.len()).rev().collect() };
        for ci in range {
            let col = &columns[ci];
            let desired: Vec<f64> = col
                .iter()
                .map(|&n| {
                    let ns: Vec<usize> = neighbors[n].iter().copied().filter(|&x| column_of[x] != ci).collect();
                    if ns.is_empty() {
                        return y[n];
                    }
                    let center = ns.iter().map(|&x| y[x] + size(x).h / 2.0).sum::<f64>() / ns.len() as f64;
                    center - size(n).h / 2.0
                })
                .collect();
            let heights: Vec<f64> = col.iter().map(|&n| size(n).h).collect();
            let placed = resolve_overlaps(&desired, &heights, spacing.vertical);
            for (k, &n) in col.iter().enumerate() {
                y[n] = placed[k];
            }
        }
    }

    // Wrap a long chain of columns into stacked bands so the result isn't a thin strip.
    let total_width: f64 = col_widths.iter().map(|w| w + spacing.horizontal).sum();
    let target_width = (area * 16.0 / 10.0).sqrt() * 1.3;
    let mut bands: Vec<Vec<usize>> = vec![(0..columns.len()).collect()];
    // Only a real chain (4+ columns) is wrapped; two or three columns read better side by side.
    if options.wrap_bands && columns.len() >= 4 && total_width > target_width * 1.5 {
        bands.clear();
        let (mut band, mut w) = (Vec::new(), 0.0);
        for (ci, &width) in col_widths.iter().enumerate() {
            if !band.is_empty() && w + width > target_width {
                bands.push(std::mem::take(&mut band));
                w = 0.0;
            }
            band.push(ci);
            w += width + spacing.horizontal;
        }
        if !band.is_empty() {
            bands.push(band);
        }
    }

    let mut out = Vec::with_capacity(m);
    let mut band_top = 0.0;
    for band in bands {
        let nodes: Vec<usize> = band.iter().flat_map(|&c| columns[c].iter().copied()).collect();
        let min_y = nodes.iter().map(|&n| y[n]).fold(f64::INFINITY, f64::min);
        let min_x = nodes.iter().map(|&n| x[n]).fold(f64::INFINITY, f64::min);
        let mut bottom = 0.0f64;
        for &n in &nodes {
            let p = Point { x: x[n] - min_x, y: (band_top + y[n] - min_y).round() };
            bottom = bottom.max(p.y + size(n).h);
            out.push((members[n], p));
        }
        band_top = bottom + spacing.horizontal;
    }
    out
}

/// Places items in order with `gap` between them, minimizing the squared distance to `desired`.
pub(crate) fn resolve_overlaps(desired: &[f64], heights: &[f64], gap: f64) -> Vec<f64> {
    struct Block {
        first: usize,
        count: usize,
        sum: f64,
        height: f64,
    }
    impl Block {
        fn top(&self) -> f64 {
            self.sum / self.count as f64
        }
    }
    let mut blocks: Vec<Block> = Vec::new();
    for i in 0..desired.len() {
        let mut b = Block { first: i, count: 1, sum: desired[i], height: heights[i] };
        while let Some(prev) = blocks.last() {
            if prev.top() + prev.height + gap <= b.top() {
                break;
            }
            let prev = blocks.pop().unwrap();
            let shift = prev.height + gap;
            b = Block {
                first: prev.first,
                count: prev.count + b.count,
                sum: prev.sum + b.sum - shift * b.count as f64,
                height: prev.height + gap + b.height,
            };
        }
        blocks.push(b);
    }
    let mut out = vec![0.0; desired.len()];
    for b in blocks {
        let mut top = b.top();
        for i in b.first..b.first + b.count {
            out[i] = top;
            top += heights[i] + gap;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sz(w: f64, h: f64) -> Size {
        Size { w, h }
    }

    fn overlaps(points: &[Point], sizes: &[Size]) -> bool {
        for i in 0..points.len() {
            for j in i + 1..points.len() {
                let (a, b) = (points[i], points[j]);
                if a.x < b.x + sizes[j].w && b.x < a.x + sizes[i].w && a.y < b.y + sizes[j].h && b.y < a.y + sizes[i].h
                {
                    return true;
                }
            }
        }
        false
    }

    #[test]
    fn parents_go_left() {
        let sizes = vec![sz(100.0, 50.0); 3];
        let p = layout(&sizes, &[(0, 1), (1, 2)], Spacing::default(), Options::default());
        assert!(p[0].x < p[1].x && p[1].x < p[2].x);
    }

    #[test]
    fn no_overlaps_and_cycles_terminate() {
        let n = 60;
        let sizes: Vec<Size> =
            (0..n).map(|i| sz(150.0 + (i % 5) as f64 * 20.0, 60.0 + (i % 7) as f64 * 30.0)).collect();
        let mut edges: Vec<(usize, usize)> = (1..n).map(|i| (i / 3, i)).collect();
        edges.extend([(5, 0), (10, 2), (59, 1), (7, 7)]);
        let p = layout(&sizes, &edges, Spacing::default(), Options::default());
        assert!(!overlaps(&p, &sizes));
        assert!(p.iter().all(|q| q.x >= 0.0 && q.y >= 0.0));
    }

    #[test]
    fn components_are_packed_apart() {
        let sizes = vec![sz(100.0, 40.0); 6];
        let p = layout(&sizes, &[(0, 1), (2, 3)], Spacing::default(), Options::default());
        assert!(!overlaps(&p, &sizes));
    }

    #[test]
    fn overlap_resolution_is_ordered_and_spaced() {
        let out = resolve_overlaps(&[0.0, 0.0, 0.0], &[10.0, 10.0, 10.0], 5.0);
        assert_eq!(out, vec![-15.0, 0.0, 15.0]);
        assert_eq!(resolve_overlaps(&[0.0, 100.0], &[10.0, 10.0], 5.0), vec![0.0, 100.0]);
    }
}
