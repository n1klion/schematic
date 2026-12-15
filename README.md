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
- `crates/cli`: the `schematic` command: `check`, `fmt`, `diff`, `layout`, `export`, `model`.
- `crates/server`: the `schematic-server` binary: axum REST API on Postgres (sqlx), also serves the web app.
- `crates/wasm`: WebAssembly bindings of the core for the browser (runs in a Web Worker).
- `spec`: the language description and example schemas, also parsed by the tests.
- `docs`: guides; [docs/writing-schemas.md](docs/writing-schemas.md) is the one for agents,
  [docs/api.md](docs/api.md) is the REST API reference.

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

## Running the server

The server is one binary: the REST API under `/api` and the built web app (`web/dist`) for everything else, with a
fallback to `index.html` for client-side routes. It needs Postgres; migrations are applied at startup.

```sh
# Everything in Docker (builds the web app and the server): http://127.0.0.1:8080
docker compose up --build

# Or only Postgres (127.0.0.1:5433) in Docker, server and web app on the host
docker compose up -d db
DATABASE_URL=postgres://schematic:schematic@127.0.0.1:5433/schematic cargo run -p schematic-server
pnpm --dir web dev    # Vite proxies /api to 127.0.0.1:8080
```

Settings come from the environment: `DATABASE_URL` (required), `BIND` (default `127.0.0.1:8080`), `STATIC_DIR`
(default `web/dist`) `RUST_LOG` (default `info`), `COOKIE_SECURE` (default `false`) and `ALLOW_SIGNUP` (default `true`). Every response carries `X-Robots-Tag: noindex, nofollow` and `/robots.txt` disallows everything. Check it with
`curl localhost:8080/api/health`.

Accounts use email and password; the session is an `HttpOnly`, `SameSite=Lax` cookie (`schematic_session`, 30 days,
sliding). **Behind HTTPS (production) set `COOKIE_SECURE=true`** so the cookie is never sent over plain HTTP; the
default `false` is for local development on `http://`. `ALLOW_SIGNUP=false` closes `POST /api/auth/signup` (403).
State-changing requests whose `Origin` header differs from the `Host` are rejected, so a reverse proxy must pass the
original `Host` through.

The server tests need Postgres too (each test gets its own fresh database, so the user must be allowed to create
databases):

```sh
docker compose up -d db
DATABASE_URL=postgres://schematic:schematic@127.0.0.1:5433/schematic cargo test --all
```

With the server running, `scripts/dev-seed.sh` creates local development users (`dev@schematic.test` and `dev2@schematic.test`, password `schematic-dev`).
Then `scripts/demo-seed.py` adds demo projects to click through: revisions, comment threads, unpublished draft
changes, an open proposal from an agent token, cross-database refs and (if generated) the stress schema.

## API for agents

Point your agent at `/llms-full.txt` on your server (for example `http://127.0.0.1:8080/llms-full.txt`): one document
with the concepts, the language, the API and step-by-step curl workflows. `/llms.txt` is the short index in the
[llmstxt.org](https://llmstxt.org) format; the raw guides are at `/docs/language.md`, `/docs/writing-schemas.md` and
`/docs/api.md`. They need no authentication. The source of the document is [docs/llms-full.md](docs/llms-full.md); a
test keeps it in sync with the API routes.

Everything the web app does is available over REST. The OpenAPI 3.1 description is at `GET /api/openapi.json`
(also `crates/server/openapi.json`), a browsable page at `GET /api/docs`, and the guide in
[docs/api.md](docs/api.md).

Agents authenticate with a personal API token: create one in the web app under **Settings -> API tokens** (user menu),
choose its scopes (`read`, `comment`, `write`) and, if you like, the projects it may touch, then send it as
`Authorization: Bearer sch_...`. The secret is shown once. A token acts as you, capped by its scopes (never owner),
and what it changes (revisions, comments, saved files) shows up in the history as "Claude Code (agent of You)".

```sh
H=http://127.0.0.1:8080
export SCHEMATIC_TOKEN=sch_...                                  # from Settings -> API tokens
A="Authorization: Bearer $SCHEMATIC_TOKEN"
curl -s -H "$A" $H/api/projects                                  # pick a project id
curl -s -H "$A" $H/api/projects/$P/files                         # pick a file id
curl -s -H "$A" $H/api/projects/$P/files/$F                      # text, version, diagnostics
curl -s -H "$A" -X PUT -H 'Content-Type: application/json' $H/api/projects/$P/files/$F \
  -d '{"text":"postgres main { table t { id bigserial [pk] } }","base_version":1}'   # 409 + current_version if stale
curl -s -H "$A" -X POST -H 'Content-Type: application/json' $H/api/projects/$P/revisions -d '{"message":"Add t"}'
```

### Proposing changes

An agent that should not change the draft itself (a token with only the `comment` scope) proposes a change: full
file texts against a published revision, which a person reviews, edits and then applies or rejects. Agents with the
`write` scope may instead edit the draft directly; proposals are the reviewable path.

```sh
BASE=$(curl -s -H "$A" "$H/api/projects/$P/revisions?limit=1" | jq '.[0].number // null')   # latest revision
curl -s -H "$A" "$H/api/projects/$P/revisions/$BASE/file?path=schema.schm" | jq -r .text > schema.schm
# ... edit schema.schm ...
jq -n --rawfile t schema.schm --argjson base "$BASE" \
  '{title: "Add orders.status", base_revision: $base, files: [{path: "schema.schm", text: $t}]}' |
  curl -s -H "$A" -H 'Content-Type: application/json' -X POST $H/api/projects/$P/proposals -d @-   # 201, "number": 7
curl -s -H "$A" $H/api/projects/$P/proposals/7 | jq '{status, closed}'   # poll: open -> applied | rejected | withdrawn
```

Details (conflicts, editing, apply modes) are in [docs/api.md](docs/api.md#proposals).

Cookie sessions (`POST /api/auth/login`, keep a cookie jar) and, for read-only access to one project, a share link's
token in the `X-Share-Token` header work too.

## License

[MIT](LICENSE)
