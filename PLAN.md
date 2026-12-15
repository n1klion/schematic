# Schematic: plan (v1)

An internal web service for database schemas. Schemas are plain text in our own language (ideas taken from DBML
and Moon Modeler), cover PostgreSQL, MongoDB and ClickHouse, and can have relationships across databases.
Schemas are grouped in per-feature projects ("sessions"). The service has a history of published revisions,
Figma-like comments on columns, fast rendering, and a REST API for agents. MIT license, monorepo.

Tasks are tracked in GitHub issues: https://github.com/n1klion/schematic/issues (one milestone per phase).

## Decisions

| Topic | Decision |
|-------|----------|
| Implementation language | **Rust everywhere**: core (parser, model, layout, diff), server (axum + sqlx + Postgres), CLI. The core is also compiled to WASM for the browser |
| Frontend | React + Vite + TS for the app shell, our own WebGL2 rendering engine, CodeMirror 6 editor. Chrome only |
| Project | A "session" for one feature: a set of schema files with their layouts and comments. No workspaces. The model is open-ended: projects hold files, files hold databases |
| History | Edits and moves stay in a draft. **Publish** creates a revision (text + layout + message). History, diff between revisions, rollback |
| Schema language | Our own syntax inspired by DBML, not DBML-compatible. Import from our own format only |
| MongoDB | Embedded documents both inline and as named `embed`s |
| ClickHouse | Tables and engines, materialized views, dictionaries |
| Layout | Stored apart from the text, per diagram. Sub-diagrams (as in Moon Modeler) are declared in the text |
| Users | Anonymous users can only view by link. MVP sign-in with email + password, Google and magic link later. Roles: owner / editor / commenter / viewer, share links with a role |
| Indexing | Blocked everywhere: `robots.txt`, `X-Robots-Tag: noindex`, `<meta name=robots>` |
| Comments | Anchored to a table column (`db.table.column`), threads, resolve. When the column is renamed or deleted the comment stays in the project's comment list. In-app notifications only |
| Editing | No real-time co-editing. Visual editing (inspector, drawing relationships) comes later |
| Agents | REST API with tokens. Agent edits arrive as **proposals** that a human can edit before publishing. No built-in AI |
| Scale | Target model: 2,200 tables (like a 12 MB `.dmm`). Pan/zoom at 60 fps |
| Deployment | VPS with docker-compose: one binary (API + SPA) and Postgres |

## Architecture

```
schematic/
  spec/            language description (language.md) and *.schm examples
  crates/core/     Rust: lexer → syntax tree → model (lowering + resolution + checks); later layout, diff, formatter
  crates/wasm/     wasm-bindgen wrapper around core for a Web Worker
  crates/cli/      schematic check / fmt / render
  crates/server/   axum: REST API, auth, projects, revisions, proposals, comments, WebSocket notifications
  web/             React shell, web/canvas (WebGL2 engine), web/editor (CodeMirror + core.wasm)
```

### Core
Parsing has two layers, which keeps the language easy to extend:
1. **Syntax tree.** A generic grammar, "statement = terms + `[settings]` + `{body}`", that knows no keywords.
   It recovers from errors and keeps exact spans. Highlighting, folding and the visual editor's precise text
   edits will work on this layer.
2. **Lowering.** The tree becomes the model (databases, tables, columns, relationships): names are resolved and
   per-engine checks run. A new construct only touches this layer. Unknown settings give a warning but are kept.

### Rendering
Each table is rasterized once into an atlas and a frame is one instanced draw call. Zoomed out, tables are
drawn simplified (LOD). Lines live in a single buffer, hit-testing uses a spatial index, and rendering runs in an
OffscreenCanvas worker where possible. "WebGL in TS or rendering in WASM" is decided by a 2,200-table benchmark.

## Phases (milestones)

0. **Core:** language, parser, model, checks, formatter, layouts, diff, WASM, CLI.
1. **Viewer:** WebGL engine, viewing a local schema, inspector, search, diagrams, auto-layout, benchmark.
2. **Backend + Editor:** server, auth, projects, drafts and published revisions, editor, share links, noindex.
3. **Comments:** column comments, threads, the project's comment list with orphaned comments, in-app notifications.
4. **Agents:** API tokens, proposals (create, edit, accept), API docs for LLMs.
5. **Export & Diff:** SQL DDL for PG/CH, Mongoose, PNG/SVG, visual revision diff.
6. **Later:** visual editing, Google and magic link.
