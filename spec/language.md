# The Schematic schema language

Schematic schemas are plain text files (`.schm`). One file describes one or more databases (PostgreSQL,
MongoDB, ClickHouse) and the relationships between them, including relationships that cross databases.
The language borrows its look from DBML, but it is its own language and is not DBML-compatible.

Table positions are **not** part of the text. They are stored separately per diagram, so the text stays small,
diffs stay readable and agents can edit it without touching coordinates.

```schm
project shop {
  note: 'Online shop'
}

postgres main {
  table users [color: #3b82f6] {
    id bigserial [pk]
    email varchar(255) [unique, not null]
    status user_status [not null, default: 'active']
    created_at timestamp with time zone [not null, default: `now()`]
    note: 'Registered shoppers'
  }

  enum user_status { active, banned }
}

mongodb app {
  collection orders {
    _id ObjectId [pk]
    customerId ObjectId [not null, ref: > main.users.id]   // crosses databases
    items OrderItem[] [not null]                           // array of a named embedded document
    shipping {                                             // inline embedded document
      city string [not null]
      zip string
    }
    indexes {
      (customerId, _id desc)
    }
  }

  embed OrderItem {
    sku string [not null]
    qty int [not null]
  }
}

clickhouse events {
  table page_views [engine: MergeTree, order_by: `(user_id, ts)`, partition_by: `toYYYYMM(ts)`] {
    ts DateTime64(3)
    user_id UInt64 [ref: > main.users.id]
    url LowCardinality(String)
  }
}

group checkout [color: #d6409f] { main.users, app.orders }
diagram "Checkout" { main.users, app.* }
```

Code blocks marked `schm` in this file and in [docs/writing-schemas.md](../docs/writing-schemas.md) are parsed by
the test suite and must produce no diagnostics.

## 1. Lexical structure

- **Comments:** `// to the end of the line` and `/* block */`.
- **Statements** end at a newline, a `,` or a `;`. Inside `[...]` and `(...)` newlines are ignored, so settings may
  span several lines.
- **Keywords** (`table`, `ref`, `not null`, ...) are case-insensitive. Names are case-sensitive.
- **Identifiers:** letters, digits, `_` and any non-ASCII letter, not starting with a digit unless the identifier
  contains a non-digit (`2fa_enabled` is fine). Any other name is written in double quotes: `"order items"`.
- **Strings:** `'single line'`, or `'''multi-line'''`. Escapes: `\'`, `\\`, `\n`, `\t`. Common indentation of
  a multi-line string is removed, together with the first and last line breaks.
- **Expressions:** `` `now()` ``, a raw piece of SQL or JavaScript kept as is.
- **Numbers:** `42`, `-1`, `3.14`.
- **Colors:** `#rgb`, `#rrggbb`, `#rrggbbaa`.

## 2. Structure

Every statement has the same shape: some **terms**, then optional **settings** in `[...]`, then an optional
**body** in `{...}`.

```
keyword name [setting, key: value] { ...statements... }
```

A file contains:

| Statement | Meaning |
|-----------|---------|
| `project <name>? { note: '...' }` | Optional project information. |
| `postgres <name> { ... }` | A PostgreSQL database (`postgresql` also works). |
| `mongodb <name> { ... }` | A MongoDB database (`mongo` also works). |
| `clickhouse <name> { ... }` | A ClickHouse database. |
| `ref ...` | A relationship (§6). |
| `group <name> [...] { ... }` | A colored group of tables (§7). |
| `diagram <name> { ... }` | A diagram: a named view of some tables with its own layout (§7). |

Database names must be unique in the file. Everything a database contains has an **id**:
`<database>.<name>` (for example `main.users`, `app.orders`, `main.billing.invoices`).

## 3. Database contents

| Statement | postgres | mongodb | clickhouse |
|-----------|:-:|:-:|:-:|
| `table <name>` | ✓ | | ✓ |
| `collection <name>` | | ✓ | |
| `embed <name>` (embedded document type) | | ✓ | |
| `view <name>` | ✓ | ✓ | ✓ |
| `materialized view <name>` | ✓ | | ✓ |
| `dictionary <name>` | | | ✓ |
| `enum <name>` | ✓ | ✓ | |
| `ref ...` | ✓ | ✓ | ✓ |

PostgreSQL tables can be put in a schema with a dotted name: `table billing.invoices`. `public.users` and
`users` are the same table.

### 3.1 Tables, collections, views

```
table <name> [table settings] {
  <column>...
  indexes { ... }
  note: '...'
  as: '''SELECT ...'''        // views and materialized views only
}
```

Table settings for every engine:

| Setting | Meaning |
|---------|---------|
| `color: #hex` | Header color. |
| `note: '...'` | Description (the same as `note:` in the body). |

Engine-specific table settings (values can be names, strings or expressions):

| Engine | Kind | Settings |
|--------|------|----------|
| clickhouse | table | `engine`, `order_by`, `partition_by`, `primary_key`, `sample_by`, `ttl`, `settings`, `cluster` |
| clickhouse | materialized view | `to` (target table), `from` (source table or `(a, b)`), `engine`, `order_by`, `partition_by`, `populate` |
| clickhouse | dictionary | `source`, `layout`, `lifetime`, `range` |
| postgres | table | `partition_by`, `inherits`, `unlogged` |
| postgres | view, materialized view | `from` |
| mongodb | collection | `capped`, `size`, `max`, `validation`, `timeseries`, `expire_after` |
| mongodb | view | `from`, `pipeline` |

A setting that is not on these lists produces a warning but is kept.

### 3.2 Columns

```
<name> <type> [column settings]
```

The type is everything between the name and the `[` (or the end of the line), so multi-word types need no quotes:
`created_at timestamp with time zone [not null]`.

Types:
- simple: `uuid`, `String`, `ObjectId`;
- with parameters: `varchar(255)`, `numeric(10, 2)`, `DateTime64(3, 'UTC')`, `Enum8('a' = 1, 'b' = 2)`;
- nested: `LowCardinality(Nullable(String))`, `Map(String, Array(UInt64))`;
- arrays: `int[]`, `string[]`, `OrderItem[]`.

Known types are checked per engine. An unknown type is a warning, not an error. The name of an `enum` or
`embed` from the same database (or a full id like `main.user_status`) is also a valid type.

Column settings:

| Setting | Meaning |
|---------|---------|
| `pk` / `primary key` | Primary key. |
| `not null` / `null` | Nullability (columns are nullable by default; `pk` implies `not null`). `required` is the same as `not null`. |
| `unique` | Unique. |
| `increment` | Auto-increment. |
| `default: <value>` | Default value: string, number, `true`/`false`/`null` or an `` `expression` ``. |
| `note: '...'` | Description. |
| `ref: <op> <target>` | Inline relationship (§6). May be given several times. |
| `check: `expr`` | Check constraint (postgres). |
| `codec`, `materialized`, `alias`, `ttl` | ClickHouse column options. |

### 3.3 Embedded documents (MongoDB)

A field holds an embedded document when its type is the name of an `embed`, or when it has a body:

```
collection orders {
  items OrderItem[]        // array of OrderItem documents
  shipping {               // one inline document
    city string
    geo { lat double, lng double }
  }
  history object[] {       // array of inline documents
    at date
    status string
  }
}
embed OrderItem { sku string, qty int }
```

An inline document gets the id `<collection id>.<field>` (for example `app.orders.shipping`) and is drawn next to
its parent. Named embeds can be used by any number of fields.

### 3.4 Indexes

```
indexes {
  email [unique]
  (customer_id, created_at desc) [name: 'orders_by_customer']
  `lower(email)` [type: btree]
  (cart_id, variant_id) [pk]
}
```

Index settings: `pk`, `unique`, `name`, `type`, `note`, `where`; for MongoDB also `sparse`, `ttl`;
for ClickHouse skip indexes `type` and `granularity`. A column may be followed by `asc`, `desc`, `text`,
`hashed` or `2dsphere`.

### 3.5 Enums

```
enum order_status {
  pending
  paid
  cancelled [note: 'Refund issued if already paid']
}
```

## 4. Notes

`note:` can be given as a setting or as a statement in a body. Multi-line notes use `'''...'''`.

## 5. Names and paths

A **path** points at a table or a column: `users`, `main.users`, `main.users.id`, `main.billing.invoices.id`.
Paths are resolved like this:
1. If the first part is the name of a database, the rest is looked up in that database.
2. Otherwise the path is looked up in the current database (the one the statement is in).
3. Otherwise in all databases. It is an error if more than one table matches.

Composite columns are written `table.(a, b)`. `db.*` means every table of a database, and `*` means every table.

## 6. Relationships

Operators:

| Op | Meaning |
|----|---------|
| `>` | many-to-one: many rows on the left point at one on the right |
| `<` | one-to-many |
| `-` | one-to-one |
| `<>` | many-to-many |

Inline, as a column setting (the left side is the column):

```
customer_id uuid [ref: > customers.id]
customerId ObjectId [ref: > main.users]     // a table without a column means its primary key
```

Standalone, at the top level or inside a database:

```
ref: orders.customer_id > customers.id
ref orders_customer: orders.customer_id > customers.id [delete: cascade, update: no action, color: #888]
ref: cart_items.(cart_id, variant_id) > carts.(id, variant_id)
ref {
  a.x > b.id
  a.y > c.id
}
```

Relationship settings: `delete` / `on delete`, `update` / `on update`, `color`, `note`.

Derived facts:
- The left column of `>` (and the right column of `<`) is a **foreign key**.
- A relationship is **optional** when its foreign key columns are nullable.
- A relationship between two databases is a **cross-database** relationship and is drawn in its own style.
- **Embedding** relationships (field → embedded document) and **lineage** (`from` → view → `to`) are derived
  automatically and are never written as `ref`.

## 7. Groups and diagrams

```
group catalog [color: #0e9f8e, note: 'Products and categories'] {
  main.products
  main.categories
}

diagram "Checkout" {
  main.users, app.orders
  app.*
  note: 'What happens at checkout'
}
```

A group is a colored cluster on the canvas. A table may be in several groups. A diagram is a named view, like
a Moon Modeler sub-diagram: it shows only its tables and has its own layout. Every file also has an implicit
main diagram with all tables.

## 8. Diagnostics

Every problem has a severity (`error` or `warning`), a code, a message and a position. The rest of the file
is still read, so one broken line never hides the whole schema.

| Code | Severity | Meaning |
|------|----------|---------|
| `syntax` | error | The text cannot be parsed. |
| `unknown-statement` | error | Unknown keyword at this place. |
| `not-supported` | error | The construct is not available for this engine. |
| `duplicate` | error | Two databases, tables, columns, enums, groups or diagrams have the same name. |
| `unresolved` | error | A path does not point at an existing table or column. |
| `ambiguous` | error | A path matches several tables. |
| `ref-mismatch` | error | The two sides of a relationship have different column counts. |
| `missing-type` | error | A column without a type and without a body. |
| `unknown-type` | warning | The type is not known for this engine. |
| `unknown-setting` | warning | The setting is not known here (it is kept). |
| `invalid-value` | error | The setting has a wrong value. |
| `engine` | warning | ClickHouse table without an engine, or a MergeTree table without `order_by`. |
