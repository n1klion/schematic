use schematic_core::*;

fn parse_clean(src: &str) -> Schema {
    let s = parse(src);
    assert!(s.diagnostics.is_empty(), "unexpected diagnostics:\n{}", render(&s));
    s
}

fn render(s: &Schema) -> String {
    s.diagnostics.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")
}

fn codes(s: &Schema) -> Vec<&'static str> {
    s.diagnostics.iter().map(|d| d.code).collect()
}

fn table<'a>(s: &'a Schema, id: &str) -> &'a Table {
    s.table(id).unwrap_or_else(|| panic!("no table {id}"))
}

fn col<'a>(t: &'a Table, name: &str) -> &'a Column {
    &t.columns[t.column(name).unwrap_or_else(|| panic!("no column {name} in {}", t.id))]
}

fn ref_between<'a>(s: &'a Schema, from: &str, to: &str) -> &'a Ref {
    s.refs
        .iter()
        .find(|r| s.tables[r.from.table].id == from && s.tables[r.to.table].id == to)
        .unwrap_or_else(|| panic!("no ref {from} -> {to}"))
}

// ---- examples ------------------------------------------------------------------------------------------------

#[test]
fn examples_parse_without_diagnostics() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/examples");
    let mut count = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "schm") {
            let src = std::fs::read_to_string(&path).unwrap();
            let s = parse(&src);
            assert!(s.diagnostics.is_empty(), "{}:\n{}", path.display(), render(&s));
            assert!(!s.tables.is_empty());
            count += 1;
        }
    }
    assert!(count >= 3);
}

#[test]
fn shop_postgres_example() {
    let src = include_str!("../../../spec/examples/shop-postgres.schm");
    let s = parse_clean(src);
    assert_eq!(s.project.as_ref().unwrap().name.as_deref(), Some("shop"));
    assert_eq!(s.tables.len(), 14);
    assert_eq!(s.refs.len(), 17);
    let orders = table(&s, "shop.orders");
    assert!(col(orders, "customer_id").fk);
    assert_eq!(col(orders, "status").enum_type, Some(0));
    // Nullable foreign key → optional relationship.
    assert!(ref_between(&s, "shop.orders", "shop.customers").optional);
    assert!(!ref_between(&s, "shop.orders", "shop.addresses").optional);
    // Self-reference.
    assert!(ref_between(&s, "shop.categories", "shop.categories").optional);
    // One-to-one.
    let ship = ref_between(&s, "shop.shipments", "shop.orders");
    assert_eq!((ship.from.cardinality, ship.to.cardinality), (Cardinality::One, Cardinality::One));
    // Composite primary key from an index.
    let items = table(&s, "shop.cart_items");
    assert_eq!(items.primary_key().len(), 2);
    assert_eq!(s.groups.len(), 3);
    assert_eq!(s.groups[1].tables.len(), 5);
    assert_eq!(s.groups[0].color.as_deref(), Some("#3E63DD"));
    assert_eq!(s.enums[0].values.len(), 5);
    assert_eq!(s.enums[0].values[4].note.as_deref(), Some("Refund issued if already paid"));
}

#[test]
fn shop_mongo_example() {
    let src = include_str!("../../../spec/examples/shop-mongo.schm");
    let s = parse_clean(src);
    // 6 collections, 1 named embed, 3 inline embeds.
    assert_eq!(s.tables.len(), 10);
    let price = table(&s, "shop.products.price");
    assert_eq!(price.kind, TableKind::Embed);
    assert_eq!(price.name, "products.price");
    assert_eq!(price.owner, Some((s.table_index("shop.products").unwrap(), 4)));
    let items = table(&s, "shop.orders.items");
    assert_eq!(items.columns.len(), 3);
    // `ref: > products` points at the primary key.
    let r = ref_between(&s, "shop.orders.items", "shop.products");
    assert_eq!(s.tables[r.to.table].columns[r.to.columns[0]].name, "_id");
    // Embedding relationships: arrays are "many".
    let addr = ref_between(&s, "shop.customers", "shop.Address");
    assert_eq!(addr.kind, RefKind::Embedding);
    assert_eq!(addr.to.cardinality, Cardinality::Many);
    let ship = ref_between(&s, "shop.orders", "shop.orders.shipping");
    assert_eq!(ship.to.cardinality, Cardinality::One);
    assert!(ship.optional);
    assert_eq!(col(table(&s, "shop.customers"), "addresses").embed, s.table_index("shop.Address"));
    // Diagrams pull in the embedded documents of their tables.
    let checkout = &s.diagrams[1];
    assert_eq!(checkout.name, "Checkout");
    let ids: Vec<&str> = checkout.tables.iter().map(|&t| s.tables[t].id.as_str()).collect();
    assert!(ids.contains(&"shop.Address"));
    assert!(ids.contains(&"shop.orders.items"));
    assert!(ids.contains(&"shop.products.price"));
}

#[test]
fn analytics_example() {
    let src = include_str!("../../../spec/examples/analytics.schm");
    let s = parse_clean(src);
    assert_eq!(s.databases.len(), 3);
    assert_eq!(s.databases[2].engine, Engine::ClickHouse);
    assert!(s.project.as_ref().unwrap().note.as_ref().unwrap().starts_with("Product analytics.\nEvents"));
    let inv = table(&s, "main.billing.invoices");
    assert_eq!(inv.schema.as_deref(), Some("billing"));
    assert_eq!(col(inv, "amount").ty.text, "numeric(12, 2)");
    assert_eq!(col(inv, "amount").options[0].key, "check");
    assert!(ref_between(&s, "app.orders", "main.users").cross_database);
    assert!(!ref_between(&s, "main.billing.invoices", "main.users").cross_database);
    let named = s.refs.iter().find(|r| r.name.as_deref() == Some("order_invoice")).unwrap();
    assert!(named.cross_database && named.optional);
    assert_eq!(named.note.as_deref(), Some("Set once the order is paid"));
    // Lineage: page_views → daily_views_mv → daily_views.
    ref_between(&s, "events.page_views", "events.daily_views_mv");
    let lin = ref_between(&s, "events.daily_views_mv", "events.daily_views");
    assert_eq!(lin.kind, RefKind::Lineage);
    let mv = table(&s, "events.daily_views_mv");
    assert!(mv.query.as_ref().unwrap().starts_with("SELECT toDate(ts)"));
    let pv = table(&s, "events.page_views");
    assert_eq!(pv.option("engine").unwrap().value, Value::Name("ReplicatedMergeTree".into()));
    assert_eq!(pv.option("order_by").unwrap().value, Value::Expr("(user_id, ts)".into()));
    let tags = &col(pv, "tags").ty;
    assert_eq!(tags.name, "Array");
    let TypeArg::Type(inner) = &tags.args[0] else { panic!() };
    assert_eq!(inner.name, "LowCardinality");
    assert_eq!(
        col(pv, "kind").ty.args,
        vec![TypeArg::Literal("'view' = 1".into()), TypeArg::Literal("'click' = 2".into())]
    );
    assert_eq!(col(table(&s, "main.users"), "created_at").ty.name, "timestamp with time zone");
    assert_eq!(s.diagrams[0].tables.len(), 4);
    assert_eq!(s.column_id(s.table_index("main.users").unwrap(), 1), "main.users.email");
}

// ---- syntax details ------------------------------------------------------------------------------------------

#[test]
fn standalone_refs_and_settings() {
    let s = parse_clean(
        "postgres db {
           table a { id int [pk]\n x int\n y int }
           table b { id int [pk]\n x int\n y int }
           ref fk_ab: a.x > b.id [delete: cascade, on update: no action, color: #888]
           ref: a.(x, y) > b.(x, y)
           ref {
             b.x - a.id
             b.y <> a.id
           }
         }",
    );
    assert_eq!(s.refs.len(), 4);
    let r = &s.refs[0];
    assert_eq!(r.name.as_deref(), Some("fk_ab"));
    assert_eq!(r.on_delete.as_deref(), Some("cascade"));
    assert_eq!(r.on_update.as_deref(), Some("no action"));
    assert_eq!(r.color.as_deref(), Some("#888"));
    assert_eq!(s.refs[1].from.columns.len(), 2);
    // `<>` marks no foreign key.
    let b = table(&s, "db.b");
    assert!(col(b, "x").fk);
    assert!(!col(b, "y").fk);
}

#[test]
fn one_to_many_marks_the_right_side() {
    let s =
        parse_clean("postgres db { table a { id int [pk] }\n table b { a_id int [not null] }\n ref: a.id < b.a_id }");
    assert!(col(table(&s, "db.b"), "a_id").fk);
    assert!(!col(table(&s, "db.a"), "id").fk);
    assert!(!s.refs[0].optional);
}

#[test]
fn paths_resolve_relative_qualified_and_global() {
    let s = parse_clean(
        "postgres one { table users { id int [pk] } }
         postgres two {
           table users { id int [pk] }
           table posts { a int [ref: > users.id]\n b int [ref: > one.users.id] }
         }
         mongodb three { collection logs { u int [ref: > posts.a] } }",
    );
    assert_eq!(ref_between(&s, "two.posts", "two.users").from.columns, vec![0]);
    ref_between(&s, "two.posts", "one.users");
    ref_between(&s, "three.logs", "two.posts");
}

#[test]
fn ambiguous_and_unresolved_paths() {
    let s = parse(
        "postgres one { table users { id int [pk] } }
         postgres two { table users { id int [pk] } }
         mongodb m { collection c { a int [ref: > users.id]\n b int [ref: > one.usrs.id]\n c int [ref: > one.users.idd] } }",
    );
    assert_eq!(codes(&s), vec!["ambiguous", "unresolved", "unresolved"]);
    assert!(s.diagnostics[1].message.contains("did you mean `one.users`"), "{}", s.diagnostics[1].message);
    assert!(s.diagnostics[2].message.contains("did you mean `id`"), "{}", s.diagnostics[2].message);
    assert!(s.refs.is_empty());
    assert_eq!(s.tables.len(), 3);
}

#[test]
fn ref_to_a_table_without_primary_key() {
    let s = parse("postgres db { table a { x int }\n table b { y int [ref: > a] } }");
    assert_eq!(codes(&s), vec!["unresolved"]);
    assert!(s.diagnostics[0].message.contains("no primary key"));
}

#[test]
fn ref_column_count_mismatch() {
    let s = parse("postgres db { table a { x int\n y int }\n table b { id int [pk] }\n ref: a.(x, y) > b.id }");
    assert_eq!(codes(&s), vec!["ref-mismatch"]);
}

#[test]
fn public_schema_is_the_default() {
    let s =
        parse_clean("postgres db { table public.users { id int [pk] }\n table t { u int [ref: > public.users.id] } }");
    assert_eq!(s.tables[0].id, "db.users");
    assert_eq!(s.refs.len(), 1);
}

#[test]
fn diagnostics_have_lines_and_columns() {
    let s = parse("postgres db {\n  table t {\n    a\n  }\n}");
    assert_eq!(s.diagnostics.len(), 1);
    let d = &s.diagnostics[0];
    assert_eq!((d.code, d.line, d.col), ("missing-type", 3, 5));
    assert_eq!(d.to_string(), "3:5: error[missing-type]: column `a` has no type");
}

#[test]
fn broken_lines_keep_the_rest() {
    let s = parse(
        "postgres db {
           table a {
             id int [pk
           }
           table b {
             id int [pk]
             a_id int [ref: > a.id]
           }
         }",
    );
    assert!(s.has_errors());
    assert_eq!(s.tables.len(), 2);
    assert_eq!(table(&s, "db.b").columns.len(), 2);
}

#[test]
fn unknown_statements() {
    let s = parse("table t { a int }\nfoo bar\npostgres db { collection c { a int }\n widget w }");
    assert_eq!(codes(&s), vec!["unknown-statement", "unknown-statement", "not-supported", "unknown-statement"]);
    assert!(s.diagnostics[0].message.contains("must be inside a database"));
}

#[test]
fn quoted_names_and_multiline_notes() {
    let s = parse_clean(
        "postgres db {
           table \"order items\" {
             \"unit price\" numeric
             note: '''
               First line.
               Second line.
             '''
           }
         }",
    );
    let t = &s.tables[0];
    assert_eq!(t.id, "db.order items");
    assert_eq!(t.columns[0].name, "unit price");
    assert_eq!(t.note.as_deref(), Some("First line.\nSecond line."));
}

#[test]
fn column_settings() {
    let s = parse_clean(
        "postgres db { table t {
           a int [pk, increment]
           b text [null, unique, default: 'x']
           c int [not null, default: -1]
           d bool [default: false]
           e timestamptz [default: `now()`]
           f text [required]
         } }",
    );
    let t = &s.tables[0];
    assert!(t.columns[0].pk && t.columns[0].increment && !t.columns[0].nullable());
    assert!(t.columns[1].unique && t.columns[1].nullable());
    assert_eq!(t.columns[1].default, Some(Value::Str("x".into())));
    assert_eq!(t.columns[2].default, Some(Value::Num("-1".into())));
    assert_eq!(t.columns[3].default, Some(Value::Bool(false)));
    assert_eq!(t.columns[4].default, Some(Value::Expr("now()".into())));
    assert!(t.columns[5].not_null);
}

#[test]
fn indexes() {
    let s = parse_clean(
        "postgres db { table t {
           a int
           b int
           indexes {
             a [unique, name: 'ix_a']
             (a, b desc) [type: btree, where: `a > 0`]
             `lower(b::text)`
           }
         } }",
    );
    let ix = &s.tables[0].indexes;
    assert_eq!(ix.len(), 3);
    assert!(ix[0].unique);
    assert_eq!(ix[0].name.as_deref(), Some("ix_a"));
    assert_eq!(ix[1].columns[1].order.as_deref(), Some("desc"));
    assert_eq!(ix[1].kind.as_deref(), Some("btree"));
    assert_eq!(ix[1].options[0].key, "where");
    assert!(ix[2].columns[0].is_expression);
}

#[test]
fn index_on_missing_column() {
    let s = parse("postgres db { table t { a int\n indexes { (a, zz) } } }");
    assert_eq!(codes(&s), vec!["unresolved"]);
}

#[test]
fn mongo_nested_inline_documents() {
    let s = parse_clean(
        "mongodb m { collection c {
           _id ObjectId [pk]
           shipping { geo { lat Double, lng Double } }
           history object[] { at Date }
           indexes { (shipping, _id) }
         } }",
    );
    let ids: Vec<&str> = s.tables.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, vec!["m.c", "m.c.shipping", "m.c.shipping.geo", "m.c.history"]);
    assert_eq!(s.tables[2].columns.len(), 2);
    assert_eq!(s.refs.iter().filter(|r| r.kind == RefKind::Embedding).count(), 3);
    assert_eq!(ref_between(&s, "m.c", "m.c.history").to.cardinality, Cardinality::Many);
}

#[test]
fn embedded_documents_outside_mongo() {
    let s = parse("postgres db { table t { meta { a int } } }");
    assert_eq!(codes(&s), vec!["not-supported"]);
    assert!(s.diagnostics[0].message.contains("only available in mongodb"));
}

#[test]
fn body_on_a_non_object_field() {
    let s = parse("mongodb m { collection c { meta String { a int } } }");
    assert_eq!(codes(&s), vec!["syntax"]);
}

#[test]
fn embed_by_full_id_from_another_database() {
    let s = parse_clean(
        "mongodb a { embed Money { amount Decimal128 } }
         mongodb b { collection c { price a.Money } }",
    );
    assert_eq!(s.tables[1].columns[0].embed, Some(0));
}

#[test]
fn duplicates() {
    let s = parse(
        "postgres db { table t { a int\n a text }\n table t { x int }\n enum e { x, x } }
         postgres db { }
         group g { db.t }\n group g { db.t }",
    );
    assert_eq!(codes(&s), vec!["duplicate", "duplicate", "duplicate", "duplicate", "duplicate"]);
}

#[test]
fn unknown_types_and_settings_are_warnings() {
    let s = parse(
        "postgres db { table t [foo: 1] { a strng [bar] } }
         clickhouse ch { table e [engine: Memory] { a Nullable(Strin)\n b LowCardinality(String) } }
         mongodb m { collection c { a ObjectID\n b string\n c Whatever } }",
    );
    let warnings: Vec<_> = s.diagnostics.iter().map(|d| (d.severity, d.code)).collect();
    assert_eq!(
        warnings,
        vec![
            (Severity::Warning, "unknown-setting"),
            (Severity::Warning, "unknown-type"),
            (Severity::Warning, "unknown-setting"),
            (Severity::Warning, "unknown-type"),
            (Severity::Warning, "unknown-type"),
        ]
    );
    assert!(!s.has_errors());
    // Unknown settings are kept.
    assert_eq!(s.tables[0].options[0].key, "foo");
}

#[test]
fn clickhouse_engine_checks() {
    let s = parse(
        "clickhouse ch {
           table a { x UInt8 }
           table b [engine: MergeTree] { x UInt8 }
           table c [engine: MergeTree, order_by: tuple()] { x UInt8 }
           table d [engine: Log] { x UInt8 }
         }",
    );
    assert_eq!(codes(&s), vec!["engine", "engine"]);
    assert_eq!(s.tables[2].option("order_by").unwrap().value, Value::Raw("tuple()".into()));
}

#[test]
fn clickhouse_has_no_enum_statement() {
    let s = parse("clickhouse ch { enum e { a } }");
    assert_eq!(codes(&s), vec!["not-supported"]);
}

#[test]
fn materialized_view_lineage_with_several_sources() {
    let s = parse_clean(
        "clickhouse ch {
           table a [engine: Memory] { x UInt8 }
           table b [engine: Memory] { x UInt8 }
           table c [engine: Memory] { x UInt8 }
           materialized view mv [from: (a, b), to: c]
         }",
    );
    let lineage: Vec<_> = s.refs.iter().filter(|r| r.kind == RefKind::Lineage).collect();
    assert_eq!(lineage.len(), 3);
}

#[test]
fn group_members_wildcards() {
    let s = parse_clean(
        "postgres a { table x { id int }\n table y { id int } }
         postgres b { table z { id int } }
         group all { * }
         group just_a { a.* }
         diagram d { b.z, a.x, b.z }",
    );
    assert_eq!(s.groups[0].tables.len(), 3);
    assert_eq!(s.groups[1].tables, vec![0, 1]);
    assert_eq!(s.diagrams[0].tables, vec![2, 0]);
}

#[test]
fn group_with_unknown_member() {
    let s = parse("postgres a { table x { id int } }\ngroup g { a.y, nope.* }");
    assert_eq!(codes(&s), vec!["unresolved", "unresolved"]);
}

#[test]
fn keywords_are_case_insensitive() {
    let s = parse_clean("Postgres db { TABLE t { a INT [PK, Not Null] } }");
    assert!(s.tables[0].columns[0].pk && s.tables[0].columns[0].not_null);
}

#[test]
fn model_serializes_to_json() {
    let s = parse_clean(include_str!("../../../spec/examples/analytics.schm"));
    let json = serde_json::to_value(&s).unwrap();
    assert_eq!(json["databases"][0]["engine"], "postgres");
    assert_eq!(json["tables"][0]["kind"], "table");
    assert_eq!(json["refs"][0]["kind"], "reference");
}

#[test]
fn settings_without_brackets() {
    let s = parse("postgres db { table t { email varchar not null\n id int pk } }");
    let msgs: Vec<_> = s.diagnostics.iter().map(|d| (d.code, d.message.as_str())).collect();
    assert_eq!(
        msgs,
        vec![("syntax", "settings go in brackets: `[not null]`"), ("syntax", "settings go in brackets: `[pk]`")]
    );
    // `timestamp with time zone` and `double precision` are still types.
    let s = parse("postgres db { table t { a timestamp with time zone\n b double precision } }");
    assert!(s.diagnostics.is_empty());
}
