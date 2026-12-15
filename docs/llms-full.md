# Schematic: everything an agent needs, in one document

Schematic is a collaborative editor for database schemas. A schema is a plain text file (`.schm`) that describes
PostgreSQL, MongoDB and ClickHouse databases and the relationships between them, including relationships that
cross databases. People edit it in a web app with a diagram; you edit it as text over a REST API. Table positions
are never part of the text.

This document is self-contained: read it once and you can read schemas, comment on them, propose changes and (with
the right token) edit them. The same files are also served separately:

- `GET /llms.txt`: short index of these docs
- `GET /api/openapi.json`: the machine-readable OpenAPI 3.1 description of every endpoint
- `GET /docs/language.md`: the formal language specification
- `GET /docs/writing-schemas.md`: the practical syntax guide
- `GET /docs/api.md`: the full REST API guide

All paths are on the same host as this document. In the examples `$H` is that origin (for example
`http://127.0.0.1:8080`), `$P` a project id and `$F` a file id.

## 1. Authentication

Agents use a personal **API token**. A person creates it in the web app (user menu, "Settings", "API tokens") and
gives it to you. Send it on every request:

```sh
H=http://127.0.0.1:8080
A="Authorization: Bearer $SCHEMATIC_TOKEN"        # the token looks like sch_...
curl -s -H "$A" $H/api/auth/me                    # {"user": {...}, "token": {"id", "name", "scopes", "project_ids"}}
```

- **Scopes** (a token has a subset, `read` is always included):
  - `read`: see projects, files, revisions, proposals and comments. Effective role `viewer`.
  - `comment`: also start comment threads, reply, resolve, and create or edit your own **proposals**. Role `commenter`.
  - `write`: also edit the draft files and publish revisions, apply proposals. Includes `comment`. Role `editor`.
- A token acts as its user, but never above its scopes, and is never an owner. The effective role in a project is the
  lower of the user's own role and the scope cap.
- **Project limit**: a token may be limited to some projects. Any other project answers 404 and is absent from
  `GET /api/projects`.
- A token cannot create or revoke tokens, create or delete projects, manage members or share links, or mark
  notifications read (403). It cannot open the WebSocket.
- A missing, malformed, expired or revoked token is always a 401 with `{"error": {"code": "unauthorized", ...}}`.
- Check what you can do first: `GET /api/auth/me` shows your scopes and project limit, `GET /api/projects` lists
  the projects you can see with your effective `role` in each.
- Everything you change is recorded with the token's name ("Claude Code (agent of Ann)"). The secret is shown once;
  never print it or commit it.

## 2. Core concepts

- **Project**: a named container with members. Roles: `viewer < commenter < editor < owner`. Everything below
  lives inside a project, addressed by its UUID.
- **Files and the draft**: a project has one or more `.schm` files (usually just `schema.schm`). The current
  `text` of the files is the **draft**: the live working copy. Each file has an integer `version` that increases on
  every save; saving needs the version you read (`base_version`), so two writers never silently overwrite each other.
- **Revisions**: *publishing* snapshots all draft files into a numbered, immutable revision (1, 2, ...) with a
  message. Revisions are the official history. "The latest published schema" means the newest revision; the draft may
  be ahead of it (`has_unpublished_changes` on the project).
- **Layout is separate**: every file also has a `layout` (table positions, a JSON string; `""` = none). It is not in the
  text. **Never send `layout` unless you were asked to**; if you omit it on a save, it is kept.
- **Proposals**: a reviewable change set. You submit the full new text of the files you changed, written against a
  published revision (`base_revision`). A person with the editor role reads the diff, may adjust it, and applies
  or rejects it. This is the normal way for an agent to change a schema. A `comment` token can propose; it cannot
  touch the draft.
- **Comments**: threads of comments anchored to a table (`column: null`) or to a column of a table in one file.
  The anchor is a **table id** (`db.table`, such as `main.users`, or `db.schema.table`) plus an optional column name.
  A thread has comments (replies), and is open or resolved. Anchors follow renames when the draft is saved; threads
  are never deleted by schema changes. Each thread reports `anchor_status`: `ok`, `missing_column`, `missing_table`
  or `missing_file`.
- **Diagnostics**: the parser's feedback for a text: `{severity: "error" | "warning", code, message, span, line, col}`.
  The API returns them whenever you save or read a file, and for proposal files.

Object ids used everywhere (comments, diffs, groups): `<database>.<table>`, `<database>.<table>.<column>`,
`<database>.<schema>.<table>` for PostgreSQL schemas, and `<collection id>.<field>` for an inline embedded document.

## 3. The schema language

Everything lives inside a database block. Statements have the shape `keyword name [settings] { body }`.

### 3.1 Rules that matter most

1. Tables and collections go **inside** `postgres <name> { }`, `mongodb <name> { }` or `clickhouse <name> { }`.
2. One column per line: `name type [settings]`. Settings go in square brackets, separated by commas.
3. Object ids are `database.name`. Use them for cross-database references, groups and diagrams.
4. No coordinates in the text, ever.
5. Columns are nullable by default. Write `not null` (or `pk`) for required ones. There is no syntax for "optional
   relationship": it follows from the foreign key's nullability.
6. When editing, change only what is needed. Keep the existing comments, order and formatting.

### 3.2 Lexical structure

- Comments: `// to end of line` and `/* block */`. Keywords are case-insensitive, names are case-sensitive.
- Statements end at a newline, `,` or `;`. Inside `[...]` and `(...)` newlines are ignored.
- Identifiers: letters, digits, `_` and non-ASCII letters. Anything else is written in double quotes: `"order items"`.
- Strings: `'single line'` or `'''multi-line'''` (common indentation removed). Escapes: `\'`, `\\`, `\n`, `\t`.
- Expressions (raw SQL or JavaScript kept as is) go in backticks: `` `now()` ``.
- Numbers `42`, `-1`, `3.14`. Colors `#rgb`, `#rrggbb`, `#rrggbbaa`.

### 3.3 File structure

| Statement | Meaning |
|-----------|---------|
| `project <name>? { note: '...' }` | Optional project information. |
| `postgres <name> { ... }` | A PostgreSQL database (`postgresql` also works). |
| `mongodb <name> { ... }` | A MongoDB database (`mongo` also works). |
| `clickhouse <name> { ... }` | A ClickHouse database. |
| `ref ...` | A relationship, at the top level or inside a database. |
| `group <name> [color: #hex, note: '...'] { ids }` | A colored cluster of tables. A table may be in several groups. |
| `diagram <name> { ids }` | A named view with its own layout. `db.*` = every table of a database, `*` = everything. |

Database names are unique in the file. What a database may contain:

| Statement | postgres | mongodb | clickhouse |
|-----------|:-:|:-:|:-:|
| `table <name>` | yes | | yes |
| `collection <name>` | | yes | |
| `embed <name>` (embedded document type) | | yes | |
| `view <name>` | yes | yes | yes |
| `materialized view <name>` | yes | | yes |
| `dictionary <name>` | | | yes |
| `enum <name> { a, b }` | yes | yes | |
| `ref ...` | yes | yes | yes |

### 3.4 Tables, columns, settings

```
table <name> [table settings] {
  <column>...
  indexes { ... }
  note: '...'
  as: '''SELECT ...'''        // views and materialized views only
}
```

A column is `<name> <type> [settings]`. The type is everything between the name and `[`, so multi-word types need
no quotes (`created_at timestamp with time zone [not null]`). Types can have parameters (`varchar(255)`,
`numeric(10, 2)`, `DateTime64(3, 'UTC')`), nest (`LowCardinality(Nullable(String))`) and be arrays (`int[]`).
Unknown types are warnings. The name of an `enum` or `embed` of the same database is a valid type.

| You want | Write |
|----------|-------|
| primary key | `[pk]` (implies `not null`) |
| required / nullable | `[not null]` (`required`) / `[null]` |
| unique | `[unique]` |
| auto increment | `[increment]` |
| default | `[default: 'text']`, `[default: 0]`, `[default: true]`, `` [default: `now()`] `` |
| description | `[note: 'text']`, or `note: 'text'` on its own line inside a table |
| check constraint (postgres) | `` [check: `amount >= 0`] `` |
| ClickHouse column options | `codec`, `materialized`, `alias`, `ttl` |
| table header color | `table t [color: #3b82f6] { ... }` |
| inline relationship | `[ref: > other.id]` (several allowed) |

Table settings by engine (values are names, strings or backtick expressions; an unknown setting is a warning and is kept):

| Engine | Kind | Settings |
|--------|------|----------|
| all | any | `color`, `note` |
| clickhouse | table | `engine`, `order_by`, `partition_by`, `primary_key`, `sample_by`, `ttl`, `settings`, `cluster` |
| clickhouse | materialized view | `to`, `from` (`x` or `(a, b)`), `engine`, `order_by`, `partition_by`, `populate` |
| clickhouse | dictionary | `source`, `layout`, `lifetime`, `range` |
| postgres | table | `partition_by`, `inherits`, `unlogged` |
| postgres | view, materialized view | `from` |
| mongodb | collection | `capped`, `size`, `max`, `validation`, `timeseries`, `expire_after` |
| mongodb | view | `from`, `pipeline` |

Indexes:

```
indexes {
  email [unique]
  (customer_id, created_at desc) [name: 'orders_by_customer']
  `lower(email)` [type: btree]
  (cart_id, variant_id) [pk]
}
```

Index settings: `pk`, `unique`, `name`, `type`, `note`, `where`; MongoDB also `sparse`, `ttl`; ClickHouse skip
indexes `type` and `granularity`. A column may be followed by `asc`, `desc`, `text`, `hashed` or `2dsphere`.

Enums: `enum order_status { pending, paid, cancelled [note: 'Refund issued if already paid'] }` (one value per line
or comma separated).

### 3.5 Relationships

| Op | Meaning | Example |
|----|---------|---------|
| `>` | many-to-one (the usual foreign key) | `author_id bigint [ref: > users.id]` |
| `<` | one-to-many | `ref: users.id < posts.author_id` |
| `-` | one-to-one | `user_id bigint [unique, ref: - users.id]` |
| `<>` | many-to-many | `ref: posts.id <> tags.id` |

The operator is required. Inline refs go on the foreign key column; a path without a column means the target's
primary key (`[ref: > customers]`). Standalone refs can be named, take settings (`delete`/`on delete`,
`update`/`on update`, `color`, `note`) and use composite keys `table.(a, b)`:

```
ref session_user: sessions.user_id > users.id [delete: cascade]
ref: cart_items.(cart_id, region) > carts.(id, region)
ref { a.x > b.id
      a.y > c.id }
```

Paths: a path whose first part is a database name is looked up in that database; otherwise in the current
database first, then in all databases (an error if several tables match). Write `db.table` when in doubt.
Embedding (field to embedded document) and lineage (`from` to view to `to`) are derived automatically and never
written as `ref`.

### 3.6 PostgreSQL example

```schm
postgres main {
  table billing.invoices [partition_by: `RANGE (issued_at)`] {
    id bigserial [pk]
    customer_id bigint [not null, ref: > public.customers.id]
    amount numeric(12, 2) [not null, check: `amount >= 0`]
    lines jsonb [not null, default: `'[]'::jsonb`]
    tags text[]
    status invoice_status [not null, default: 'open']
    issued_at timestamptz [not null]
    indexes {
      customer_id
      `lower(lines->>'sku')` [name: 'invoices_sku', type: btree]
      issued_at [where: `amount > 0`]
    }
  }

  enum invoice_status { open, paid, void }

  table customers [color: #3b82f6, note: 'Paying customers'] {
    id bigserial [pk]
    name text [not null]
    deleted_at timestamptz
  }

  view active_customers [from: customers] {
    id bigint
    name text
    as: '''
      SELECT id, name FROM customers WHERE deleted_at IS NULL
    '''
  }
}
```

PostgreSQL schemas are dotted names (`billing.invoices`); `public.customers` and `customers` are the same table.
Multi-word types (`timestamp with time zone`, `double precision`) need no quotes.

### 3.7 MongoDB example (with embedded documents)

```schm
mongodb app {
  collection orders [note: 'One checkout'] {
    _id ObjectId [pk]
    customerId ObjectId [not null, ref: > customers]
    status String [not null, note: 'pending | paid | shipped']
    items OrderItem[] [not null]
    shipping {
      city String [not null]
      zip String
      geo { lat Double, lng Double }
    }
    history object[] {
      at Date [not null]
      status String
    }
    indexes {
      (customerId, status)
      (shipping, _id)
    }
  }

  embed OrderItem {
    sku String [not null]
    qty Int [not null]
    price Decimal128 [not null]
  }

  collection customers {
    _id ObjectId [pk]
    email String [not null]
  }
}
```

- A field whose type is an `embed` name holds that document; `Name[]` holds an array of them.
- A field with a body (`shipping { ... }`) holds an inline document; `object[] { ... }` an array of them. Inline
  documents nest; their ids are `app.orders.shipping`, `app.orders.shipping.geo`.
- Common types: `ObjectId`, `String`, `Number`, `Int`, `Long`, `Double`, `Decimal128`, `Boolean`, `Date`, `Mixed`
  (case-insensitive).

### 3.8 ClickHouse example

```schm
clickhouse events [cluster: 'main'] {
  table page_views [engine: ReplicatedMergeTree, order_by: `(user_id, ts)`, partition_by: `toYYYYMM(ts)`, ttl: `ts + INTERVAL 90 DAY`] {
    ts DateTime64(3, 'UTC') [not null]
    user_id UInt64
    url LowCardinality(String)
    referrer Nullable(String)
    props Map(String, String) [codec: `ZSTD(3)`]
    kind Enum8('view' = 1, 'click' = 2)
    indexes {
      url [type: bloom_filter, granularity: 4]
    }
  }

  table daily [engine: SummingMergeTree, order_by: `(day, url)`] {
    day Date
    url LowCardinality(String)
    views UInt64
  }

  materialized view daily_mv [from: page_views, to: daily] {
    as: '''
      SELECT toDate(ts) AS day, url, count() AS views
      FROM page_views GROUP BY day, url
    '''
  }

  dictionary users_dict [source: `POSTGRESQL(host 'pg' db 'main' table 'users')`, layout: hashed, lifetime: 300] {
    id UInt64 [pk]
    email String
  }
}
```

- Every table needs `engine`; `*MergeTree` engines need `order_by` (`` order_by: `tuple()` `` for none).
- ClickHouse type names are case-sensitive (`String`, not `string`). There is no `enum` statement: use `Enum8(...)`.

### 3.9 Cross-database references, groups, diagrams

```schm
postgres main {
  table users {
    id bigserial [pk]
  }
}

mongodb app {
  collection orders {
    _id ObjectId [pk]
    userId Long [not null, ref: > main.users.id]
  }
}

clickhouse events {
  table clicks [engine: MergeTree, order_by: `ts`] {
    ts DateTime
    user_id UInt64 [ref: > main.users.id]
    order_id String [ref: > app.orders]
  }
}

group users [color: #3b82f6] {
  main.users
  app.orders
}

diagram "Events" { events.*, main.users }
```

### 3.10 Diagnostics

| Code | Severity | Usual cause and fix |
|------|----------|---------------------|
| `syntax` | error | Missing bracket, setting outside `[...]`, stray character. Read the line; the rest of the file is still parsed. |
| `unknown-statement` | error | Typo in a keyword, a table outside a database. |
| `not-supported` | error | A construct the engine lacks (`collection` in postgres, `enum` in clickhouse). |
| `duplicate` | error | A name is defined twice. |
| `unresolved` | error | A path points at nothing. Use the suggestion in the message, or add the database prefix. |
| `ambiguous` | error | Several tables match a path. Write `db.table`. |
| `ref-mismatch` | error | Composite ref with different column counts on the two sides. |
| `missing-type` | error | A column without a type. |
| `invalid-value` | error | Wrong kind of value (`color: red`; use `#ff0000`). |
| `unknown-type` | warning | Misspelled or unknown type. Extension types can stay. |
| `unknown-setting` | warning | Misspelled setting (it is kept). |
| `engine` | warning | ClickHouse table without `engine`, or MergeTree without `order_by`. |

A diagnostic message looks like `12:5: error[unresolved]: table main.users has no column idd; did you mean id?`.
Lines and columns are 1-based. Fix every error; fix warnings only when they are real mistakes.

Common mistakes:

```text
table users { ... }                        // error: tables must be inside a database block
postgres main { table users { email } }    // error[missing-type]: every column needs a type
email varchar not null                     // error: settings go in brackets: [not null]
user_id int [ref: users.id]                // error: the operator is required: [ref: > users.id]
collection c { meta String { a Int } }     // error: only object / object[] (or no type) fields take a body
clickhouse ch { enum e { a } }             // error[not-supported]: use Enum8('a' = 1)
x string                                   // in ClickHouse: warning[unknown-type], it is String
```

## 4. API reference for agents

JSON over HTTP under `/api`. Timestamps are RFC 3339, ids are UUIDs (a malformed id in a path is a 404).
Send `Content-Type: application/json` on bodies. The full machine-readable description is at `/api/openapi.json`.
"Role" is the minimum effective role: `read` tokens are viewers, `comment` tokens commenters, `write` tokens editors.

### 4.1 Projects and files

| Endpoint | Role | Notes |
|----------|------|-------|
| `GET /api/auth/me` | any | `{user, token}`; `token` is `{id, name, scopes, project_ids}` |
| `GET /api/projects` | any | `[{id, name, description, role, member_count, file_count, created_at, updated_at}]` |
| `GET /api/projects/{id}` | viewer | project with your `role`, `latest_revision` (number or `null`), `has_unpublished_changes` |
| `GET /api/projects/{id}/files` | viewer | `[{id, path, version, updated_at, updated_by, agent}]` (no text) |
| `GET /api/projects/{id}/files/{file_id}` | viewer | `{id, path, text, layout, version, updated_at, updated_by, diagnostics}`, the draft |
| `PUT /api/projects/{id}/files/{file_id}` | editor | body `{text?, layout?, base_version}` -> `{version, updated_at, diagnostics}` |
| `POST /api/projects/{id}/files` | editor | `{path, text?}` -> 201 `{id, path, version, updated_at, diagnostics}`; path ends with `.schm`, unique |
| `PATCH /api/projects/{id}/files/{file_id}` | editor | `{path}` renames a file |
| `DELETE /api/projects/{id}/files/{file_id}` | editor | 204 |

```json
// GET /api/projects/{id}/files/{file_id}
{ "id": "019e...", "path": "schema.schm", "text": "postgres main { ... }", "layout": "", "version": 3,
  "updated_at": "2026-01-01T10:00:00Z", "updated_by": "Ann",
  "diagnostics": [{ "severity": "error", "code": "duplicate", "message": "table `users` is defined twice",
                    "span": {"start": 0, "end": 1}, "line": 1, "col": 1 }] }
```

`PUT` is optimistic: `base_version` must equal the file's current `version`, otherwise 409 with `current_version`.
Omitted fields are kept, each save increments `version`. A text with errors is still saved; the response's
`diagnostics` (`null` when only `layout` was sent) tell you what to fix. Text is limited to 16 MiB.

### 4.2 Revisions (published history)

| Endpoint | Role | Notes |
|----------|------|-------|
| `GET /api/projects/{id}/revisions?before=&limit=` | viewer | newest first; `limit` 1 to 200 (default 50) |
| `GET /api/projects/{id}/revisions/{number}` | viewer | revision with `files: [{path, size}]` |
| `GET /api/projects/{id}/revisions/{number}/file?path=` | viewer | `{path, text, layout, diagnostics}` of that revision |
| `GET /api/projects/{id}/revisions/{number}/diff?against=` | viewer | `against`: a revision number, `draft` or `previous` (default); lists what takes that side to this revision, so `draft` reads in reverse |
| `POST /api/projects/{id}/revisions` | editor | `{message}` (1 to 500 chars) -> 201 revision. 409 `nothing to publish` when the draft equals the latest revision |
| `POST /api/projects/{id}/revisions/{number}/restore` | editor | replaces the draft files with that revision's |

A revision is `{number, message, created_by, agent, proposal, created_at, summary: {added, removed, changed}}`.
The diff lists per path the semantic changes: `{files: [{path, status, layout_changed, changes: [{display, kind,
object, id, renamed_from?}]}]}`; `kind` is `added`, `removed`, `changed` or `renamed`.

### 4.3 Proposals

| Endpoint | Role | Notes |
|----------|------|-------|
| `POST /api/projects/{id}/proposals` | commenter | `{title, description?, base_revision, files: [{path, text?, layout?, deleted?}]}` -> 201 |
| `GET /api/projects/{id}/proposals?status=&before=&limit=` | viewer | `status` `open` (default), `closed` or `all` |
| `GET /api/projects/{id}/proposals/{number}` | viewer | the proposal, files, conflicts |
| `PUT /api/projects/{id}/proposals/{number}` | author or editor | `{title?, description?, files?}` while open; `{path, revert: true}` drops a file |
| `GET /api/projects/{id}/proposals/{number}/file?path=` | viewer | `{path, change, text, layout, base_text, base_layout, diagnostics}` |
| `GET /api/projects/{id}/proposals/{number}/diff?against=` | viewer | `base` (default) or `draft` |
| `POST /api/projects/{id}/proposals/{number}/apply` | editor | `{mode: "publish" or "draft", message?, overwrite?}` |
| `POST /api/projects/{id}/proposals/{number}/reject` | editor | `{reason?}` |
| `POST /api/projects/{id}/proposals/{number}/withdraw` | author | no body |

A proposal is `{number, title, description, status, base_revision, author, agent, created_at, updated_at,
files: [{path, change, size}], conflicts: [{path, reason}], closed, applied_revision}`. `status` is `open`, then
one of `applied`, `rejected`, `withdrawn` (final; `closed.reason` may say why). Rules:

- `base_revision` is required: the revision your texts were written against, or `null` for an empty project.
- `files` has 1 to 500 entries. Send only the files you changed, with their **full text**. A path that exists in
  the base is a modification, any other path an addition; `deleted: true` removes a file.
- An entry identical to the base is a 400, as is an unknown base revision. `title` 1 to 200 characters.
- A proposal conflicts when the draft changed a file it touches after the base revision. A reviewer must resolve it
  (apply with `overwrite`) or you create a new proposal against the newer revision.

### 4.4 Comments

| Endpoint | Role | Notes |
|----------|------|-------|
| `GET /api/projects/{id}/comments?file_id=&status=&anchor_status=` | viewer | threads, newest activity first; `status` `open` (default), `resolved` or `all` |
| `GET /api/projects/{id}/comments/counts?file_id=` | viewer | `[{file_id, table, column, open}]` |
| `POST /api/projects/{id}/comments` | commenter | `{file_id, table, column?, body}` -> 201 thread |
| `POST /api/projects/{id}/comments/{thread_id}/replies` | commenter | `{body}` -> 201 comment |
| `PATCH /api/projects/{id}/comments/{thread_id}/{comment_id}` | commenter, own comment | `{body}` |
| `DELETE /api/projects/{id}/comments/{thread_id}/{comment_id}` | commenter, own comment | 204 (soft delete) |
| `POST /api/projects/{id}/comments/{thread_id}/resolve` | thread creator or editor | -> thread |
| `POST /api/projects/{id}/comments/{thread_id}/reopen` | thread creator or editor | -> thread |

`table` is a table id (`main.users`); an unambiguous bare table name (`users`) is accepted and normalized. The
table (and column) must exist in the file's current draft, else 400. `body` is trimmed, 1 to 10000 characters.

```json
{ "id": "019e...", "file_id": "019e...", "file_path": "schema.schm",
  "anchor": { "table": "main.users", "column": "email" }, "anchor_status": "ok",
  "created_by": { "id": "...", "name": "Ann" }, "created_at": "...",
  "resolved_at": null, "resolved_by": null, "last_activity_at": "...",
  "comments": [{ "id": "019e...", "author": { "id": "...", "name": "Ann" }, "body": "Is email unique?",
                 "created_at": "...", "edited_at": null, "deleted": false }] }
```

### 4.5 Notifications (read only for tokens)

`GET /api/notifications?unread_only=&before=&limit=` and `GET /api/notifications/unread_count` work with a token
(limited to its projects) and tell you about replies to your threads, published revisions and proposal decisions.
Marking them read needs a browser session.

### 4.6 Export (SQL and Mongoose)

`GET /api/projects/{id}/export?format=sql|mongoose&path=&revision=&db=` (viewer) returns generated code as plain
text (a download named `<file-stem>.sql` or `<file-stem>.models.ts`). `format=sql` writes DDL for the file's
`postgres` and `clickhouse` databases, `format=mongoose` TypeScript Mongoose schemas for its `mongodb` databases; the
other databases are skipped with a comment. `path` is required unless the project has exactly one file, `revision`
omitted means the draft, `db` limits the output to one database (400 for an unknown one or the wrong engine). A file
with errors is still exported; the headers `X-Schematic-Errors` and `X-Schematic-Warnings` count the diagnostics.

```sh
curl -s -H "$A" "$H/api/projects/$P/export?format=sql&path=schema.schm&db=main"   # DDL of one database, from the draft
curl -s -H "$A" "$H/api/projects/$P/export?format=mongoose&revision=3&path=schema.schm" -o models.ts
```

## 5. Errors

Every error has a status code and the same body:

```json
{ "error": { "code": "conflict", "message": "the file was changed by someone else: current version is 4",
             "current_version": 4 } }
```

| Status | `code` | Meaning |
|--------|--------|---------|
| 400 | `bad_request` | Invalid body or value: bad path, text too big, an anchor that does not exist, a no-op proposal entry, ... Read `message`. |
| 401 | `unauthorized` | No or invalid, expired or revoked token. Stop and ask the user for a new token. |
| 403 | `forbidden` | You can see the project but your scope or role is too low (for example a `read` token commenting, a `comment` token saving a file). Do not retry; use a lower-privilege path (comment, or propose) or ask for a broader token. |
| 404 | `not_found` | Missing, deleted, or no access (existence is never revealed): also a project outside the token's project limit. |
| 409 | `conflict` | See below. |
| 503 | `unavailable` | The database is down; retry later. |

The common 409s:

- **Stale `base_version`** (`PUT` file): the error has `current_version`. Re-read the file (`GET`), re-apply your
  change on the new text, and `PUT` again with the new `base_version`. Never just resend with the new number
  without re-reading: you would overwrite the other change.
- **Proposal conflicts** (`apply`): the error has `conflicts: [{path, reason}]` with `reason` `draft_changed` or
  `published_changed`. As the author, create a new proposal against the newest revision.
- **`nothing to publish`**: the draft equals the latest revision (also for `apply` with `mode: publish`).
- Duplicate file path, member exists, last owner, too many tokens.

A **400 with diagnostics**: saving a file never fails because of schema errors (the text is stored and the errors
come back in `diagnostics`), but invalid input around it does (a malformed path, `layout` that is not a JSON
object, an unknown `base_revision`, a proposal entry that changes nothing). Always inspect `diagnostics` after a
write and fix errors with a follow-up save.

## 6. Example workflows

All examples assume:

```sh
H=http://127.0.0.1:8080                       # the origin this document came from
A="Authorization: Bearer $SCHEMATIC_TOKEN"    # never print or log it
J='Content-Type: application/json'
```

### (a) Read a project's latest published schema

```sh
curl -s -H "$A" $H/api/projects | jq '.[] | {id, name, role}'          # pick a project
P=<project id>
curl -s -H "$A" $H/api/projects/$P | jq '{latest_revision, has_unpublished_changes}'
N=$(curl -s -H "$A" "$H/api/projects/$P/revisions?limit=1" | jq '.[0].number // empty')   # empty = nothing published yet
curl -s -H "$A" $H/api/projects/$P/revisions/$N | jq '.files'          # [{path, size}]
curl -s -H "$A" "$H/api/projects/$P/revisions/$N/file?path=schema.schm" | jq -r .text
```

The published schema is the source of truth for reviews. To see the unpublished draft instead, list the files
(`GET /api/projects/$P/files`) and read one (`GET /api/projects/$P/files/$F`, field `text`).

### (b) Answer a question with a comment on a column

```sh
F=$(curl -s -H "$A" $H/api/projects/$P/files | jq -r '.[] | select(.path=="schema.schm") | .id')
# Anchor: table id (db.table) and optionally a column. Both must exist in the draft.
jq -n --arg f "$F" '{file_id: $f, table: "main.users", column: "email",
  body: "Yes: users.email has a unique index (see the schema). Case-insensitive uniqueness is not enforced."}' |
  curl -s -H "$A" -H "$J" -X POST $H/api/projects/$P/comments -d @- | jq '{id, anchor, anchor_status}'
```

This needs the `comment` scope. Before starting a new thread, check whether one already exists
(`GET .../comments?file_id=$F`) and reply there instead (workflow e).

### (c) Propose a change, then poll

```sh
# 1. The latest revision is the base.
BASE=$(curl -s -H "$A" "$H/api/projects/$P/revisions?limit=1" | jq '.[0].number // null')
# 2. Read the file from that revision and edit it (keep everything else byte for byte).
curl -s -H "$A" "$H/api/projects/$P/revisions/$BASE/file?path=schema.schm" | jq -r .text > schema.schm
#    ... edit schema.schm: add `status varchar(20) [not null, default: 'new']` to main.orders ...
# 3. Propose it. Only changed files go in; text is the full new file.
jq -n --rawfile t schema.schm --argjson base "$BASE" \
  '{title: "Add orders.status", description: "Needed for the dashboard filter.", base_revision: $base,
    files: [{path: "schema.schm", text: $t}]}' |
  curl -s -H "$A" -H "$J" -X POST $H/api/projects/$P/proposals -d @- | jq '{number, status, conflicts}'
# 4. Poll every few minutes (do not hammer): open -> applied | rejected | withdrawn.
N=<proposal number>
curl -s -H "$A" $H/api/projects/$P/proposals/$N | jq '{status, applied_revision, closed, conflicts}'
# 5. See what the reviewer finally applied, if they edited it:
curl -s -H "$A" $H/api/projects/$P/proposals/$N/diff
```

The proposal's file may carry diagnostics: `GET .../proposals/$N/file?path=schema.schm` returns `diagnostics` for your
text; check it right after creating and fix with `PUT .../proposals/$N` (`{"files":[{"path":"schema.schm","text":...}]}`).
Needs the `comment` scope. If the status becomes `rejected`, read `closed.reason` and any comments before trying again.

### (d) Edit the draft directly (`write` scope), then publish

```sh
F=<file id>
# 1. Read text and version.
curl -s -H "$A" $H/api/projects/$P/files/$F > file.json
V=$(jq .version file.json); jq -r .text file.json > schema.schm
#    ... edit schema.schm ...
# 2. Save with the version you read. 409 + current_version means someone else saved first: re-read and redo.
jq -n --rawfile t schema.schm --argjson v "$V" '{text: $t, base_version: $v}' |
  curl -s -w '\nHTTP %{http_code}\n' -H "$A" -H "$J" -X PUT $H/api/projects/$P/files/$F -d @- | tee out.txt
# 3. Check diagnostics: the response has them. Fix errors with another save (use the new `version`).
head -n1 out.txt | jq '.diagnostics[] | select(.severity=="error")'
# 4. Review your change, then publish. The diff of the latest revision `against=draft` reads in reverse:
#    it is what restoring the revision would change, so `numeric(14, 2) -> numeric(12, 2)` means your draft has 14.
L=$(curl -s -H "$A" "$H/api/projects/$P/revisions?limit=1" | jq '.[0].number')
curl -s -H "$A" "$H/api/projects/$P/revisions/$L/diff?against=draft" | jq -r '.files[].changes[].display'
curl -s -H "$A" -H "$J" -X POST $H/api/projects/$P/revisions -d '{"message":"Add orders.status"}' | jq '{number, message}'
```

Publish only when asked to, or when the project's rules say so; the draft is the live working copy of everyone
else too. For a project with no revision yet, skip the diff step.

### (e) Reply to and resolve a comment thread

```sh
# Find open threads (newest activity first).
curl -s -H "$A" "$H/api/projects/$P/comments?status=open" |
  jq '.[] | {id, anchor, anchor_status, last: .comments[-1].body}'
T=<thread id>
# Reply (also allowed on resolved threads).
curl -s -H "$A" -H "$J" -X POST $H/api/projects/$P/comments/$T/replies \
  -d '{"body":"Done in proposal #7: the column is now NOT NULL."}' | jq '{id, body}'
# Resolve it when the question is answered (the thread's creator or an editor; reopen to undo).
curl -s -H "$A" -X POST $H/api/projects/$P/comments/$T/resolve | jq '{id, resolved_at}'
```

Resolving is for the thread's creator or an editor: with a plain `comment` token on someone else's thread you get a
403, so reply and let the creator resolve it.

## 7. Rules of thumb for agents

- **Prefer proposals** over editing the draft, unless you were explicitly asked to edit and your token has `write`.
  Never publish a revision on your own initiative.
- **Never send `layout`**, unless asked. Omitting it keeps the existing positions. Never put coordinates in text.
- **Small, focused proposals**: one concern per proposal, with a clear title and a description that says why.
  Reviewers can apply or reject each independently.
- **Read before you write**: read the latest revision (or draft) fully, edit that text, send the whole new text.
  Change only what is needed: keep comments, order and formatting of the rest of the file.
- **Check diagnostics after every write** (save, create or edit a proposal): fix every error, and every warning that
  is a real mistake, before you consider the task done. A saved text with errors is still stored.
- **Keep ids stable when renaming.** Ids are `db.table` and `db.table.column`, and comment threads follow them.
  The server detects a rename by comparing the old and new schema (`diff`): within one table, a removed column and
  an added column count as a rename only when there is exactly one such pair and their definitions are identical
  (type, `pk`, `not null`, `unique`, default, note, other settings). A table is a rename only when it is the only
  removed and the only added table of the same kind in the same database and it has exactly the same column names.
  So: rename one thing per edit, and do not change the type, settings or other columns in the same edit.
  Otherwise the old object looks removed and a new one added, and the threads on it become `missing_table` /
  `missing_column`. Check with `GET .../diff` that your change shows `renamed` and not `removed` plus `added`.
- **Match the schema's style** and its engine's conventions (ClickHouse needs `engine` and `order_by`).
- **Stay in scope**: use the narrowest token path, do not retry a 403, and stop on 401.
- **Ids first**: reference objects by id (`main.users.id`), use `db.table` when a name could be ambiguous.
- **Do not hammer the API**: poll proposals at a sensible interval, and send one request per change.
- **Be honest in comments**: answer from the schema; say when it does not contain the answer.
- **Never print, log or store the token.**
