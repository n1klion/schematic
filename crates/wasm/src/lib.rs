//! WebAssembly bindings of `schematic-core`, meant to run in a Web Worker.
//!
//! The model crosses the boundary as a JSON string (`JSON.parse` is fast), positions and sizes as typed arrays:
//! `Float64Array [x0, y0, x1, y1, ...]` in the order of `diagramTables()`.
//!
//! ```js
//! import init, { Document, format, diff, exportSql } from "./schematic_wasm.js";
//! await init();
//! const doc = new Document(text);
//! const model = JSON.parse(doc.modelJson());
//! const tables = doc.diagramTables("");            // Uint32Array of table indices
//! const xy = doc.resolve(layoutJson, "", undefined); // Float64Array of positions
//! const { output, diagnostics, error } = JSON.parse(exportSql(text, undefined)); // or exportMongoose
//! ```

use schematic_core::Schema;
use schematic_core::export::Format;
use schematic_core::layout::{self, Layout, Point, Size, Style};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Document {
    schema: Schema,
}

#[wasm_bindgen]
impl Document {
    /// Parses a schema. Never throws: problems are in `diagnosticsJson()`.
    #[wasm_bindgen(constructor)]
    pub fn new(src: &str) -> Document {
        Document { schema: schematic_core::parse(src) }
    }

    /// The whole model (databases, tables, refs, groups, diagrams, diagnostics) as JSON.
    #[wasm_bindgen(js_name = modelJson)]
    pub fn model_json(&self) -> String {
        serde_json::to_string(&self.schema).expect("model serializes")
    }

    #[wasm_bindgen(js_name = diagnosticsJson)]
    pub fn diagnostics_json(&self) -> String {
        serde_json::to_string(&self.schema.diagnostics).expect("diagnostics serialize")
    }

    #[wasm_bindgen(js_name = hasErrors)]
    pub fn has_errors(&self) -> bool {
        self.schema.has_errors()
    }

    #[wasm_bindgen(js_name = tableCount)]
    pub fn table_count(&self) -> usize {
        self.schema.tables.len()
    }

    /// Table indices shown in a diagram (`""` is the main diagram), or `undefined` for an unknown diagram.
    #[wasm_bindgen(js_name = diagramTables)]
    pub fn diagram_tables(&self, diagram: &str) -> Option<Vec<u32>> {
        layout::diagram_tables(&self.schema, diagram).map(|t| t.into_iter().map(|i| i as u32).collect())
    }

    /// Estimated `[w, h]` per table, for all tables, until the renderer measures real text.
    #[wasm_bindgen(js_name = estimateSizes)]
    pub fn estimate_sizes(&self) -> Vec<f64> {
        layout::estimate_sizes(&self.schema).into_iter().flat_map(|s| [s.w, s.h]).collect()
    }

    /// Auto layout of a diagram in a style (`left_to_right`, `pipeline`, `compact`).
    /// `sizes`: `[w, h]` per table for all tables, or `undefined` for estimates.
    pub fn arrange(&self, diagram: &str, style: &str, sizes: Option<Vec<f64>>) -> Result<Vec<f64>, JsError> {
        arrange(&self.schema, diagram, style, sizes).map_err(|e| JsError::new(&e))
    }

    /// Auto layout of only some tables of a diagram: `tables` are table indices (the selection), `positions` the current
    /// `[x, y]` of every table of the diagram (`diagramTables()` order). Returns positions in that shape; tables outside
    /// the selection keep theirs. The arranged block is anchored where the selection was and shifted right/down only as
    /// far as needed to clear the other tables.
    #[wasm_bindgen(js_name = arrangeSubset)]
    pub fn arrange_subset(
        &self,
        diagram: &str,
        style: &str,
        tables: Vec<u32>,
        positions: Vec<f64>,
        sizes: Option<Vec<f64>>,
    ) -> Result<Vec<f64>, JsError> {
        let selected: Vec<usize> = tables.into_iter().map(|t| t as usize).collect();
        arrange_subset(&self.schema, diagram, style, &selected, &positions, sizes).map_err(|e| JsError::new(&e))
    }

    /// Positions of a diagram from a stored layout (JSON); tables without one are placed next to related tables.
    pub fn resolve(&self, layout_json: &str, diagram: &str, sizes: Option<Vec<f64>>) -> Result<Vec<f64>, JsError> {
        resolve(&self.schema, layout_json, diagram, sizes).map_err(|e| JsError::new(&e))
    }

    /// The layout with new positions for a diagram (`positions` in `diagramTables()` order), pruned of tables and
    /// diagrams that no longer exist. With `style`, the diagram's auto-arrange style is stored too (it applies to tables
    /// added later). Returns the layout JSON to store.
    #[wasm_bindgen(js_name = storePositions)]
    pub fn store_positions(
        &self,
        layout_json: &str,
        diagram: &str,
        positions: Vec<f64>,
        style: Option<String>,
    ) -> Result<String, JsError> {
        store_positions(&self.schema, layout_json, diagram, &positions, style.as_deref()).map_err(|e| JsError::new(&e))
    }
}

/// Formats schema text. Throws with the syntax diagnostics (JSON) when the text can't be parsed.
#[wasm_bindgen]
pub fn format(src: &str) -> Result<String, JsError> {
    schematic_core::format::format(src)
        .map_err(|d| JsError::new(&serde_json::to_string(&d).expect("diagnostics serialize")))
}

/// Semantic diff of two schema texts, as JSON `{ changes: [...] }`.
#[wasm_bindgen]
pub fn diff(old: &str, new: &str) -> String {
    let d = schematic_core::diff::diff(&schematic_core::parse(old), &schematic_core::parse(new));
    serde_json::to_string(&d).expect("diff serializes")
}

/// SQL DDL for the PostgreSQL and ClickHouse databases of a schema text (or the one database `db`), as JSON
/// `{ output, diagnostics, error }`. `output` is `null` and `error` a message when the export cannot run (an unknown
/// database, or one of the wrong engine). A schema with errors is still exported; its diagnostics are listed.
#[wasm_bindgen(js_name = exportSql)]
pub fn export_sql(src: &str, db: Option<String>) -> String {
    export_json(src, Format::Sql, db.as_deref())
}

/// TypeScript Mongoose schemas for the MongoDB databases of a schema text (or the one database `db`), as JSON
/// `{ output, diagnostics, error }` (see `exportSql`).
#[wasm_bindgen(js_name = exportMongoose)]
pub fn export_mongoose(src: &str, db: Option<String>) -> String {
    export_json(src, Format::Mongoose, db.as_deref())
}

#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ---- plain Rust, testable without a JS host ------------------------------------------------------------------

pub fn export_json(src: &str, format: Format, db: Option<&str>) -> String {
    let schema = schematic_core::parse(src);
    let result = schematic_core::export::export(&schema, format, db);
    let (output, error) = match result {
        Ok(output) => (Some(output), None),
        Err(e) => (None, Some(e.to_string())),
    };
    serde_json::json!({ "output": output, "diagnostics": schema.diagnostics, "error": error }).to_string()
}

fn style(name: &str) -> Result<Style, String> {
    serde_json::from_value(serde_json::Value::String(name.to_string()))
        .map_err(|_| format!("unknown style `{name}`; expected left_to_right, pipeline or compact"))
}

fn sizes(schema: &Schema, sizes: Option<Vec<f64>>) -> Result<Vec<Size>, String> {
    match sizes {
        None => Ok(layout::estimate_sizes(schema)),
        Some(v) if v.len() == schema.tables.len() * 2 => Ok(v.chunks(2).map(|c| Size { w: c[0], h: c[1] }).collect()),
        Some(v) => Err(format!("expected {} sizes ([w, h] per table), got {} numbers", schema.tables.len(), v.len())),
    }
}

fn tables(schema: &Schema, diagram: &str) -> Result<Vec<usize>, String> {
    layout::diagram_tables(schema, diagram).ok_or_else(|| format!("no diagram `{diagram}`"))
}

fn flat(points: Vec<Point>) -> Vec<f64> {
    points.into_iter().flat_map(|p| [p.x, p.y]).collect()
}

pub fn arrange(schema: &Schema, diagram: &str, style_name: &str, s: Option<Vec<f64>>) -> Result<Vec<f64>, String> {
    let (tables, sizes, style) = (tables(schema, diagram)?, sizes(schema, s)?, style(style_name)?);
    Ok(flat(layout::arrange(schema, &tables, &sizes, style)))
}

pub fn arrange_subset(
    schema: &Schema,
    diagram: &str,
    style_name: &str,
    selected: &[usize],
    positions: &[f64],
    s: Option<Vec<f64>>,
) -> Result<Vec<f64>, String> {
    let (tables, sizes, style) = (tables(schema, diagram)?, sizes(schema, s)?, style(style_name)?);
    if positions.len() != tables.len() * 2 {
        return Err(format!("expected {} positions, got {} numbers", tables.len(), positions.len()));
    }
    if let Some(t) = selected.iter().find(|t| !tables.contains(t)) {
        return Err(format!("table {t} is not in diagram `{diagram}`"));
    }
    let current: Vec<Point> = positions.chunks(2).map(|c| Point { x: c[0], y: c[1] }).collect();
    Ok(flat(layout::arrange_subset(schema, &tables, selected, &current, &sizes, style)))
}

pub fn resolve(schema: &Schema, layout_json: &str, diagram: &str, s: Option<Vec<f64>>) -> Result<Vec<f64>, String> {
    let layout = Layout::from_json(layout_json).map_err(|e| format!("invalid layout: {e}"))?;
    let (tables, sizes) = (tables(schema, diagram)?, sizes(schema, s)?);
    Ok(flat(layout::resolve(schema, &layout, diagram, &tables, &sizes)))
}

pub fn store_positions(
    schema: &Schema,
    layout_json: &str,
    diagram: &str,
    positions: &[f64],
    style_name: Option<&str>,
) -> Result<String, String> {
    let mut layout = Layout::from_json(layout_json).map_err(|e| format!("invalid layout: {e}"))?;
    let tables = tables(schema, diagram)?;
    if positions.len() != tables.len() * 2 {
        return Err(format!("expected {} positions, got {} numbers", tables.len(), positions.len()));
    }
    let points: Vec<Point> = positions.chunks(2).map(|c| Point { x: c[0], y: c[1] }).collect();
    layout.set_positions(schema, diagram, &tables, &points);
    if let Some(name) = style_name {
        layout.diagrams.entry(diagram.to_string()).or_default().style = Some(style(name)?);
    }
    layout.prune(schema);
    Ok(layout.to_json())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: &str = include_str!("../../../spec/examples/shop-mongo.schm");

    #[test]
    fn arrange_and_store_round_trip() {
        let schema = schematic_core::parse(SRC);
        let xy = arrange(&schema, "", "compact", None).unwrap();
        assert_eq!(xy.len(), schema.tables.len() * 2);
        let json = store_positions(&schema, "", "", &xy, None).unwrap();
        let back = resolve(&schema, &json, "", None).unwrap();
        assert_eq!(back, xy);
    }

    #[test]
    fn subset_keeps_unselected_tables_and_style_is_stored() {
        let schema = schematic_core::parse(SRC);
        let xy = arrange(&schema, "", "left_to_right", None).unwrap();
        let after = arrange_subset(&schema, "", "compact", &[1, 2, 3], &xy, None).unwrap();
        assert_eq!(after.len(), xy.len());
        for t in [0usize, 4, 5, 6, 7, 8, 9] {
            assert_eq!(after[t * 2..t * 2 + 2], xy[t * 2..t * 2 + 2], "table {t}");
        }
        assert!(arrange_subset(&schema, "", "compact", &[99], &xy, None).unwrap_err().contains("not in diagram"));
        assert!(
            arrange_subset(&schema, "", "compact", &[1], &[0.0], None).unwrap_err().contains("expected 10 positions")
        );
        let json = store_positions(&schema, "", "", &after, Some("compact")).unwrap();
        assert!(json.contains("\"style\": \"compact\""), "{json}");
        assert!(store_positions(&schema, "", "", &after, Some("sideways")).unwrap_err().contains("unknown style"));
    }

    #[test]
    fn errors_are_readable() {
        let schema = schematic_core::parse(SRC);
        assert!(arrange(&schema, "", "sideways", None).unwrap_err().contains("unknown style"));
        assert!(arrange(&schema, "Nope", "compact", None).unwrap_err().contains("no diagram"));
        assert!(arrange(&schema, "", "compact", Some(vec![1.0])).unwrap_err().contains("expected 10 sizes"));
        assert!(resolve(&schema, "{", "", None).unwrap_err().contains("invalid layout"));
        assert!(store_positions(&schema, "", "", &[1.0], None).unwrap_err().contains("expected 10 positions"));
    }

    #[test]
    fn export_returns_output_and_diagnostics() {
        let v: serde_json::Value = serde_json::from_str(&export_json(SRC, Format::Mongoose, None)).unwrap();
        assert!(v["output"].as_str().unwrap().contains("export const customersSchema = new Schema({"));
        assert_eq!(v["diagnostics"], serde_json::json!([]));
        assert!(v["error"].is_null());

        let v: serde_json::Value =
            serde_json::from_str(&export_sql("postgres d { table t { id int [pk] } }", None)).unwrap();
        assert!(v["output"].as_str().unwrap().contains("CREATE TABLE t ("));
    }

    #[test]
    fn export_reports_problems_without_throwing() {
        let v: serde_json::Value = serde_json::from_str(&export_sql(SRC, Some("shop".into()))).unwrap();
        assert!(v["output"].is_null());
        assert!(v["error"].as_str().unwrap().contains("use the mongoose format"));
        let v: serde_json::Value = serde_json::from_str(&export_mongoose(SRC, Some("nope".into()))).unwrap();
        assert!(v["error"].as_str().unwrap().contains("no database `nope`"));
        // A schema with errors is still exported, with its diagnostics.
        let v: serde_json::Value =
            serde_json::from_str(&export_sql("postgres d { table t { a } table u { id int } }", None)).unwrap();
        assert!(v["output"].as_str().unwrap().contains("CREATE TABLE u ("));
        assert_eq!(v["diagnostics"][0]["code"], "missing-type");
    }

    #[test]
    fn custom_sizes_are_used() {
        let schema =
            schematic_core::parse("postgres d { table a { id int [pk] }\n table b { a_id int [ref: > a.id] } }");
        let xy = arrange(&schema, "", "left_to_right", Some(vec![500.0, 100.0, 100.0, 100.0])).unwrap();
        // b starts right of a's 500 px width.
        assert!(xy[2] > 500.0, "{xy:?}");
    }
}
