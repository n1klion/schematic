# Writing Schematic schemas: a guide for agents

This guide is for AI agents (and people) who read and edit `.schm` files. It covers what you need to write
correct schemas. The complete reference is [spec/language.md](../spec/language.md).

Every ` ```schm ` block in this file is parsed by the test suite and must produce no diagnostics, so the
examples are guaranteed to be valid.

## Rules that matter most

1. **Everything lives inside a database block.** A file has one or more `postgres <name> { }`,
   `mongodb <name> { }` or `clickhouse <name> { }` blocks. Tables outside a database are an error.
2. **One column per line:** `name type [settings]`. Settings always go in square brackets, separated by commas.
3. **Object ids are `database.name`.** You need them for relationships across databases, groups and diagrams:
   `main.users`, `main.users.id`, `app.orders`.
4. **Positions are not in the text.** Never add coordinates; the layout is stored separately.
5. **Nullable is the default.** Write `not null` (or `pk`) when a column is required. Whether a relationship is
   optional follows from its foreign key's nullability; there is no separate syntax for it.
6. **Keep the user's style.** When editing, change only what is needed. Keep comments, order and formatting.

## Cheat sheet

```schm
project demo {
  note: 'What this schema is about'
}

postgres main {
  table users [color: #3b82f6, note: 'Registered users'] {
    id bigserial [pk]
    email varchar(255) [unique, not null]
    role user_role [not null, default: 'member']
    created_at timestamp with time zone [not null, default: `now()`]
    deleted_at timestamptz
  }

  enum user_role { admin, member }

  table posts {
    id bigserial [pk]
    author_id bigint [not null, ref: > users.id]
    title text [not null]
    indexes {
      (author_id, id desc)
    }
  }
}
```

| You want | Write |
|----------|-------|
| primary key | `[pk]` |
| required | `[not null]` (`[required]` also works) |
| unique | `[unique]` |
| auto increment | `[increment]` |
| default value | `[default: 'text']`, `[default: 0]`, `[default: true]`, `` [default: `now()`] `` |
| description | `[note: 'text']` on a column, or `note: 'text'` on its own line in a table |
| many-to-one reference | `` [ref: > other_table.id] `` |
| reference to the primary key | `[ref: > other_table]` |
| reference into another database | `[ref: > main.users.id]` |
| header color | `table t [color: #3b82f6] { ... }` |
| SQL or JS expression | backticks: `` `now()` `` |
| multi-line text | `'''...'''` (the indentation is removed) |
| a name with spaces or dots | double quotes: `"order items"` |
| a comment | `// ...` or `/* ... */` |

## Relationships

| Operator | Meaning | Example |
|----------|---------|---------|
| `>` | many-to-one (the usual foreign key) | `author_id bigint [ref: > users.id]` |
| `<` | one-to-many | `ref: users.id < posts.author_id` |
| `-` | one-to-one | `user_id bigint [unique, ref: - users.id]` |
| `<>` | many-to-many | `ref: posts.id <> tags.id` |

Inline refs go on the foreign key column. Standalone refs can be named and take settings:

```schm
postgres main {
  table users {
    id bigserial [pk]
  }

  table sessions {
    token text [pk]
    user_id bigint [not null]
    device_id bigint
  }

  table devices {
    id bigserial [pk]
  }

  ref session_user: sessions.user_id > users.id [delete: cascade]
  ref: sessions.device_id > devices.id [delete: set null, update: no action]
}
```

Composite keys use `table.(a, b)`:

```schm
postgres main {
  table carts {
    id uuid [pk]
    region text [pk]
  }

  table cart_items {
    cart_id uuid [not null]
    cart_region text [not null]
    sku text [not null]
    indexes {
      (cart_id, cart_region, sku) [pk]
    }
  }

  ref: cart_items.(cart_id, cart_region) > carts.(id, region)
}
```

How names are found: a path starting with a database name is looked up in that database; otherwise in the
current database first, then in all databases. If two databases have a table with the same name, write the
database name.

## PostgreSQL

```schm
postgres main {
  table billing.invoices [partition_by: `RANGE (issued_at)`] {
    id bigserial [pk]
    customer_id bigint [not null, ref: > public.customers.id]
    amount numeric(12, 2) [not null, check: `amount >= 0`]
    lines jsonb [not null, default: `'[]'::jsonb`]
    tags text[]
    issued_at timestamptz [not null]
    indexes {
      customer_id
      `lower(lines->>'sku')` [name: 'invoices_sku', type: btree]
      issued_at [where: `amount > 0`]
    }
  }

  table customers {
    id bigserial [pk]
    name text [not null]
  }

  view active_customers [from: customers] {
    id bigint
    name text
    as: '''
      SELECT id, name FROM customers WHERE NOT deleted
    '''
  }
}
```

- PostgreSQL schemas use a dotted name: `table billing.invoices`. `public.customers` and `customers` are the same table.
- Multi-word types need no quotes: `timestamp with time zone`, `double precision`, `character varying(20)`.
- Arrays are `type[]`. Enums are `enum name { a, b }`, used as the column type.
- `view` and `materialized view` may list `from:` sources; this draws lineage lines.

## MongoDB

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

- `collection` is a collection, `embed` is a reusable embedded document type.
- A field whose type is an `embed` name holds that document; `Name[]` holds an array of them.
- A field with a body (`shipping { ... }`) holds an inline document; `object[] { ... }` is an array of them.
  Inline documents can nest. Their ids are `app.orders.shipping`, `app.orders.shipping.geo`.
- `[ref: > customers]` points at the referenced collection's `_id` (its `pk`).
- Common types: `ObjectId`, `String`, `Number`, `Int`, `Long`, `Double`, `Decimal128`, `Boolean`, `Date`, `Mixed`.
  Type names are case-insensitive.

## ClickHouse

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

- Every table needs `engine`, and `*MergeTree` engines need `order_by` (use `` order_by: `tuple()` `` for none).
- Wrap expressions in backticks: `` order_by: `(user_id, ts)` ``.
- ClickHouse type names are case-sensitive: `String`, not `string`.
- There is no `enum` statement; use `Enum8(...)`/`Enum16(...)`.
- A `materialized view` with `from:` and `to:` draws `source → view → target`. Several sources: `from: (a, b)`.

## Several databases in one file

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

- A `group` is a colored cluster on the canvas; a table can be in several groups.
- A `diagram` is a separate view with its own layout. `db.*` means every table of a database, `*` everything.
  Embedded documents follow their collections into groups and diagrams automatically.

## Common mistakes

```text
table users { ... }                        // error: tables must be inside a database block
postgres main { table users { email } }    // error[missing-type]: every column needs a type
email varchar not null                     // error: settings go in brackets → email varchar [not null]
user_id int [ref: users.id]                // error: the operator is required → [ref: > users.id]
a timestamptz [default: now()]             // accepted, but prefer backticks for expressions: [default: `now()`]
collection c { meta String { a Int } }     // error: only `object`/`object[]` fields (or no type) take a body
clickhouse ch { enum e { a } }             // error[not-supported]: use Enum8('a' = 1)
x string                                   // in ClickHouse: warning[unknown-type], it's `String`
```

## Diagnostics and how to fix them

Diagnostics look like `12:5: error[unresolved]: table `main.users` has no column `idd`; did you mean `id`?`.
Lines and columns are 1-based. Errors mean the schema is wrong; warnings mean something is unusual but
the schema still works. Fix all errors; only fix warnings when they are real mistakes.

| Code | Usual cause | Fix |
|------|-------------|-----|
| `syntax` | Missing bracket, setting outside `[...]`, stray character | Look at the line; the rest of the file is still read |
| `unknown-statement` | Typo in a keyword, a table outside a database, `key:` that isn't `note:` or `as:` | Use a keyword from the error message |
| `not-supported` | A construct the engine doesn't have (`collection` in postgres, `enum` in clickhouse) | Use the engine's construct |
| `missing-type` | A column without a type | Add the type |
| `unresolved` | A path to a table or column that doesn't exist | Use the suggestion, or add the database prefix |
| `ambiguous` | Two databases have a table with this name | Write `db.table` |
| `ref-mismatch` | Composite ref with different column counts | Same number of columns on both sides |
| `duplicate` | A name is defined twice | Rename or merge |
| `invalid-value` | Wrong kind of value (`color: red`) | Use the form from the message (`#ff0000`) |
| `unknown-type` (warning) | A type the engine doesn't know, or a misspelled one | Fix the spelling; extension types (PostGIS etc.) can stay |
| `unknown-setting` (warning) | A setting that isn't known here | Fix the spelling; it is kept either way |
| `engine` (warning) | ClickHouse table without `engine`, MergeTree without `order_by` | Add them |

## Checking your work

The `schematic` command line tool (`cargo run -p schematic-cli --`, or the installed binary) reads a file or `-`
for standard input:

```text
schematic check schema.schm            # diagnostics as file:line:col: severity[code]: message; exit 1 on errors
schematic check --json schema.schm     # the same as JSON, for tools
schematic fmt --write schema.schm      # canonical formatting; keeps comments and one-line lists
schematic diff before.schm after.schm  # what your edit changed: + added, - removed, ~ changed, → renamed
schematic model schema.schm            # the parsed model as JSON (tables, columns, refs, ...)
schematic export schema.schm --format sql [--db main] [-o out.sql]   # DDL, see "Export" below
```

Run `check` after every edit and `diff` before submitting, to make sure the change is exactly what was asked for.

## Export

A schema can be turned into code: `schematic export FILE --format sql|mongoose [--db NAME] [-o OUT]`, the
`GET /api/projects/{id}/export` endpoint, and `exportSql` / `exportMongoose` in the WebAssembly package. `--db` exports
one database; without it every database the format applies to is exported and the others are skipped with a comment
(naming a database of the wrong engine is an error). The output is deterministic: tables, enums and indexes keep the
order of the file. A file with errors is still exported without what could not be read, and the output header says so
(the CLI also prints the diagnostics and exits with 1).

**`--format sql`** writes `-- Generated by Schematic from <database>` and then, for each `postgres` or `clickhouse`
database:

- *PostgreSQL*: `CREATE SCHEMA` for schemas other than `public`, `CREATE TYPE ... AS ENUM`, `CREATE TABLE` (types as
  written, `NOT NULL`, `DEFAULT`, `UNIQUE`, `CHECK`, inline or composite `PRIMARY KEY`, `UNLOGGED`, `INHERITS`,
  `PARTITION BY`), views and materialized views that have `as:`, `CREATE [UNIQUE] INDEX` (with `type`, `where`,
  `include`), foreign keys as `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` after all tables (with `ON DELETE` /
  `ON UPDATE`), and `COMMENT ON` for notes. `increment` on a `serial` type changes nothing; on `smallint`, `integer` or
  `bigint` it becomes `GENERATED BY DEFAULT AS IDENTITY` (a `default` on such a column is dropped); on other types it is
  ignored with a comment. String defaults are quoted, `` `expressions` `` are written as they are.
- *ClickHouse*: `CREATE DATABASE IF NOT EXISTS`, `CREATE TABLE db.t` with `ENGINE`, `PARTITION BY`, `PRIMARY KEY`,
  `ORDER BY`, `SAMPLE BY`, `TTL`, `SETTINGS` and `COMMENT` from the table settings, `ON CLUSTER` from `cluster:` on
  the table or the database, column `DEFAULT` / `MATERIALIZED` / `ALIAS` / `CODEC` / `TTL` / notes as `COMMENT`, skip
  indexes (`type`, `granularity`), dictionaries, views and materialized views (`TO target AS ...`, or an inner engine
  with `POPULATE`). A table without `engine` is a `MergeTree`; without `order_by` it is sorted by its `pk` columns, or
  `tuple()`. Nullability is part of the ClickHouse type, so write `Nullable(String)`; `not null` changes nothing.
- *Relationships*: references between databases are not constraints; they are written as
  `-- cross-database ref: child -> parent`. ClickHouse has no foreign keys, so its references are comments too, and
  so are many-to-many relationships (use a join table).

Limitations: the order of views is the order in the file (a view that reads another view must come after it); the
columns of a view are not written (its query defines them); column notes of views are not exported; `ref` to a
view is a comment; `unique` on ClickHouse columns does nothing and `pk` only sets the default `ORDER BY` (write `order_by` and `primary_key` for more).

**`--format mongoose`** writes TypeScript for the `mongodb` databases, one `Schema` per collection and per embedded
document type, no models (register them with `model('orders', ordersSchema)` and the collection name), plus
`export type X = InferSchemaType<typeof xSchema>`. Embedded types come first and each schema after the types it uses;
an embedding that would be circular becomes `Schema.Types.Mixed`. Types: `String`, `Number`, `Boolean`, `Date`,
`Buffer`, `Map`, `ObjectId`, `Mixed`, `Decimal128`, `UUID`, `Int32` (`int`), `BigInt` (`long`), `Double` (`double`);
an unknown type becomes `Mixed` with a comment. `not null` and `pk` give `required: true`, `unique` gives
`unique: true`, `default:` is written as a JS value (`` `Date.now` `` stays an expression), an `enum` type gives
`type: String, enum: [...]`, and `[]` gives `[type]`. A `ref` to a collection of the same schema file gives
`ref: 'collection'`, with a comment when it points at a field other than `_id`; refs to embedded types or to other
engines are comments. An `_id ObjectId` field is not declared (Mongoose adds it); embedded schemas get `_id: false`
unless they declare `_id`. Indexes become `schema.index({ field: 1 | -1 | 'text' ... }, { unique, name, sparse,
expireAfterSeconds, partialFilterExpression })`; indexes on expressions are skipped with a comment. Collections take
`capped` / `size` / `max` and `timeseries`; a MongoDB `view` with a source becomes a schema with `viewOn` and
`pipeline`. Notes become `/** */` and `//` comments.

## Editing checklist

1. Find the object by its id (`main.users`) and change only its block.
2. Add new tables next to related ones, in the same database block.
3. Add `not null` to required columns and `pk` to the primary key; make foreign keys `ref: >` to the target's id.
4. Add a `note` when the purpose of a table or column isn't obvious from its name.
5. Run `schematic check` and fix every error (and every warning that is a real mistake), then `schematic fmt --write`.
6. Run `schematic diff` against the original and check that only the requested changes are there.
