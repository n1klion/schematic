//! Helpers shared by the API test files.
#![allow(dead_code)] // Each test crate uses a different subset.

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use http_body_util::BodyExt;
use schematic_server::{AppState, Config, app};
use sqlx::PgPool;
use tempfile::TempDir;
use tower::ServiceExt;

pub const INDEX: &str = "<!doctype html><title>spa</title>";

pub fn config(dir: &TempDir) -> Config {
    Config {
        database_url: String::new(),
        bind: "127.0.0.1:0".parse().unwrap(),
        static_dir: dir.path().into(),
        cookie_secure: false,
        allow_signup: true,
    }
}

/// Returns the app and the temp dir that holds its static files (keep it alive while the app is used).
pub fn test_app(db: PgPool) -> (Router, TempDir) {
    test_app_with(db, |_| {})
}

pub fn test_app_with(db: PgPool, tweak: impl FnOnce(&mut Config)) -> (Router, TempDir) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), INDEX).unwrap();
    std::fs::create_dir(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/x.js"), "console.log(1)").unwrap();
    let mut config = config(&dir);
    tweak(&mut config);
    (app(AppState::new(db, config)), dir)
}

pub async fn send(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, String) {
    let response = app.clone().oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    (parts.status, parts.headers, String::from_utf8(bytes.to_vec()).unwrap())
}

pub async fn get(app: &Router, uri: &str) -> (StatusCode, HeaderMap, String) {
    send(app, Request::get(uri).body(Body::empty()).unwrap()).await
}
