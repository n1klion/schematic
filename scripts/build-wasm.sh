#!/usr/bin/env bash
# Builds core.wasm with JS bindings.
#   scripts/build-wasm.sh [web|nodejs] [OUT_DIR]   (default: web, crates/wasm/pkg)
# Needs: rustup target add wasm32-unknown-unknown; cargo install wasm-bindgen-cli --version <same as Cargo.lock>
set -euo pipefail
cd "$(dirname "$0")/.."
target="${1:-web}"
out="${2:-crates/wasm/pkg}"
cargo build --profile wasm --target wasm32-unknown-unknown -p schematic-wasm
wasm-bindgen --remove-name-section --remove-producers-section --target "$target" --out-dir "$out" target/wasm32-unknown-unknown/wasm/schematic_wasm.wasm
if command -v wasm-opt >/dev/null; then
  wasm-opt -Os --enable-bulk-memory --enable-nontrapping-float-to-int "$out/schematic_wasm_bg.wasm" -o "$out/schematic_wasm_bg.wasm"
fi
ls -l "$out"/*.wasm
