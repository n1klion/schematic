# Schematic

A web service for database schemas: PostgreSQL, MongoDB and ClickHouse in one text format, relationships across
databases, per-feature projects, published revisions, comments on columns, fast rendering, and a REST API for
agents. Work in progress; see [PLAN.md](PLAN.md) and the [issues](https://github.com/n1klion/schematic/issues).

## The schema language

```
postgres main {
  table users {
    id bigserial [pk]
    email varchar(255) [unique, not null]
  }
}

mongodb app {
  collection orders {
    _id ObjectId [pk]
    userId Long [not null, ref: > main.users.id]
    shipping { city String, zip String }
  }
}
```

For agents (and people) editing schemas: [docs/writing-schemas.md](docs/writing-schemas.md). The full reference is
[spec/language.md](spec/language.md), with examples in [spec/examples](spec/examples).

## Layout

- `crates/core`: lexer, syntax tree, model, name resolution, per-engine checks, formatter, semantic diff,
  auto-layouts and the stored layout format (Rust).
- `crates/cli`: the `schematic` command: `check`, `fmt`, `diff`, `layout`, `model`.
- `crates/wasm`: WebAssembly bindings of the core for the browser (runs in a Web Worker).
- `spec`: the language description and example schemas, also parsed by the tests.
- `docs`: guides; [docs/writing-schemas.md](docs/writing-schemas.md) is the one for agents.

## Development

```sh
cargo test
cargo clippy --all-targets -- -D warnings
cargo run -p schematic-cli -- check spec/examples/analytics.schm

# Benchmark: parse, format, diff and lay out a generated 2,200-table schema
cargo run --release -p schematic-core --example bench -- 2200

# Draw an auto layout as SVG
cargo run -p schematic-core --example layout_svg -- spec/examples/shop-mongo.schm compact /tmp/shop.svg

# WebAssembly (needs `rustup target add wasm32-unknown-unknown` and wasm-bindgen-cli 0.2.130)
scripts/build-wasm.sh web                       # → crates/wasm/pkg
scripts/build-wasm.sh nodejs /tmp/wasm-node && node crates/wasm/tests/smoke.mjs /tmp/wasm-node
```

## License

[MIT](LICENSE)
