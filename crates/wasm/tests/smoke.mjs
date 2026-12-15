// Smoke test of the generated bindings in Node:
//   scripts/build-wasm.sh nodejs /tmp/schematic-wasm && node crates/wasm/tests/smoke.mjs /tmp/schematic-wasm
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const pkg = path.resolve(process.argv[2] ?? "crates/wasm/pkg-node");
const wasm = createRequire(import.meta.url)(path.join(pkg, "schematic_wasm.js"));
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const text = readFileSync(path.join(root, "spec/examples/shop-mongo.schm"), "utf8");

const doc = new wasm.Document(text);
assert.equal(doc.hasErrors(), false);
const model = JSON.parse(doc.modelJson());
assert.equal(model.tables.length, doc.tableCount());
assert.equal(model.tables[0].id, "shop.customers");

const tables = doc.diagramTables("");
assert.ok(tables instanceof Uint32Array);
assert.equal(tables.length, model.tables.length);
assert.equal(doc.diagramTables("Nope"), undefined);

const xy = doc.arrange("", "compact", undefined);
assert.ok(xy instanceof Float64Array);
assert.equal(xy.length, tables.length * 2);
const layout = doc.storePositions("", "", xy);
assert.deepEqual(Array.from(doc.resolve(layout, "", undefined)), Array.from(xy));
assert.throws(() => doc.arrange("", "sideways", undefined), /unknown style/);

assert.equal(wasm.format("postgres d{table t{a int}}"), "postgres d {\n  table t { a int }\n}\n");
assert.throws(() => wasm.format("postgres d { table t { a int [pk }"), /syntax/);
const diff = JSON.parse(wasm.diff("postgres d { table t { a int } }", "postgres d { table t { a text } }"));
assert.equal(diff.changes[0].fields[0].new, "text");

const mongoose = JSON.parse(wasm.exportMongoose(text, undefined));
assert.match(mongoose.output, /export const customersSchema = new Schema\(\{/);
assert.deepEqual(mongoose.diagnostics, []);
const sql = JSON.parse(wasm.exportSql(text, "shop"));
assert.equal(sql.output, null);
assert.match(sql.error, /use the mongoose format/);
assert.match(JSON.parse(wasm.exportSql("postgres d { table t { id int [pk] } }", undefined)).output, /CREATE TABLE t \(/);

const broken = new wasm.Document("postgres d { table t { a } }");
assert.equal(JSON.parse(broken.diagnosticsJson())[0].code, "missing-type");

// Speed on a big generated schema, when given.
if (process.argv[3]) {
  const big = readFileSync(process.argv[3], "utf8");
  let t = performance.now();
  const d = new wasm.Document(big);
  const parseMs = performance.now() - t;
  t = performance.now();
  const m = JSON.parse(d.modelJson());
  const jsonMs = performance.now() - t;
  t = performance.now();
  d.arrange("", "left_to_right", undefined);
  console.log(`big: ${m.tables.length} tables, parse ${parseMs.toFixed(0)} ms, model JSON ${jsonMs.toFixed(0)} ms, arrange ${(performance.now() - t).toFixed(0)} ms`);
}
console.log(`ok: wasm ${wasm.version()}`);
