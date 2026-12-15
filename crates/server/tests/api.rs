//! API tests. They need a running Postgres: set `DATABASE_URL` (see README). `#[sqlx::test]` creates a fresh
//! database per test and applies the migrations.

mod common;

use axum::http::{StatusCode, header};
use common::{INDEX, get, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn health_is_ok(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, _, body) = get(&app, "/api/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), json!({ "status": "ok", "db": "ok" }));
}

#[sqlx::test(migrations = "./migrations")]
async fn health_reports_a_broken_database(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    db.close().await;
    let (status, _, body) = get(&app, "/api/health").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["error"]["code"], "unavailable");
}

#[sqlx::test(migrations = "./migrations")]
async fn version_lists_server_and_core(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, _, body) = get(&app, "/api/version").await;
    assert_eq!(status, StatusCode::OK);
    let json: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["server"], env!("CARGO_PKG_VERSION"));
    assert_eq!(json["core"], schematic_core::VERSION);
}

#[sqlx::test(migrations = "./migrations")]
async fn unknown_api_route_is_a_json_404(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = get(&app, "/api/nope/at/all").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(headers[header::CONTENT_TYPE], "application/json");
    let json: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["error"]["code"], "not_found");
    assert!(json["error"]["message"].is_string());
}

#[sqlx::test(migrations = "./migrations")]
async fn spa_routes_fall_back_to_index(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = get(&app, "/p/some/route").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, INDEX);
    assert_eq!(headers[header::CACHE_CONTROL], "no-cache");
    let (status, _, body) = get(&app, "/").await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, INDEX));
}

#[sqlx::test(migrations = "./migrations")]
async fn assets_are_cached_for_long(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = get(&app, "/assets/x.js").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, "console.log(1)");
    assert_eq!(headers[header::CACHE_CONTROL], "public, max-age=31536000, immutable");
}
