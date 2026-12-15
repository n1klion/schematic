//! API tests. They need a running Postgres: set `DATABASE_URL` (see README). `#[sqlx::test]` creates a fresh
//! database per test and applies the migrations.

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use schematic_server::{AppState, Config, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use tempfile::TempDir;
use tower::ServiceExt;

const INDEX: &str = "<!doctype html><title>spa</title>";

/// Returns the app and the temp dir that holds its static files (keep it alive while the app is used).
fn test_app(db: PgPool) -> (Router, TempDir) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), INDEX).unwrap();
    std::fs::create_dir(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/x.js"), "console.log(1)").unwrap();
    let config =
        Config { database_url: String::new(), bind: "127.0.0.1:0".parse().unwrap(), static_dir: dir.path().into() };
    (app(AppState { db, config }), dir)
}

async fn get(app: &Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, String) {
    let response = app.clone().oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    (parts.status, parts.headers, String::from_utf8(bytes.to_vec()).unwrap())
}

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
