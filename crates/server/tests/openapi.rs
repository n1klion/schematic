//! The OpenAPI document, the docs page and the crawler rules. Need Postgres, see `tests/api.rs`.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{get, send, test_app};
use schematic_server::{DOC_ROUTES, ROUTES};
use serde_json::Value;
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn serves_the_openapi_document(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = get(&app, "/api/openapi.json").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers[header::CONTENT_TYPE], "application/json");
    let spec: Value = serde_json::from_str(&body).unwrap();
    assert!(spec["openapi"].as_str().unwrap().starts_with("3.1."));
    for (path, item) in spec["paths"].as_object().unwrap() {
        for (method, op) in item.as_object().unwrap() {
            assert!(op["operationId"].is_string(), "{method} {path}: operationId");
            assert!(
                op["responses"].as_object().unwrap().keys().any(|c| c.starts_with('2') || c == "101"),
                "{method} {path}: 2xx"
            );
        }
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn serves_the_docs_page(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = get(&app, "/api/docs").await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/html"));
    assert!(body.contains("/api/openapi.json"));
    assert!(!body.contains("https://"), "the page must not depend on external resources");
}

/// Every route in `ROUTES` (which equals the spec, see the unit test) is really registered with that method:
/// the router answers neither 405 nor its "no such API route" fallback.
#[sqlx::test(migrations = "./migrations")]
async fn every_documented_route_is_served(db: PgPool) {
    let (app, _dir) = test_app(db);
    let id = "019e0000-0000-7000-8000-000000000000";
    for (method, template) in ROUTES {
        let path = template
            .replace("{id}", id)
            .replace("{file_id}", id)
            .replace("{thread_id}", id)
            .replace("{comment_id}", id)
            .replace("{user_id}", id)
            .replace("{link_id}", id)
            .replace("{number}", "1")
            .replace("{token}", "nope");
        let request = Request::builder().method(method.to_uppercase().as_str()).uri(&path).body(Body::empty()).unwrap();
        let (status, _, body) = send(&app, request).await;
        assert_ne!(status, StatusCode::METHOD_NOT_ALLOWED, "{method} {template}");
        assert!(!body.contains("no such API route"), "{method} {template} is not routed");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn robots_header_is_on_every_response(db: PgPool) {
    let (app, _dir) = test_app(db);
    for uri in ["/api/health", "/p/some/spa/route", "/assets/x.js", "/api/nope", "/assets/missing.js", "/robots.txt"] {
        let (_, headers, _) = get(&app, uri).await;
        assert_eq!(headers["x-robots-tag"], "noindex, nofollow", "{uri}");
    }
    let (status, headers, _) = get(&app, "/api/nope").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(headers["x-robots-tag"], "noindex, nofollow");
}

#[sqlx::test(migrations = "./migrations")]
async fn serves_robots_txt_without_a_static_file(db: PgPool) {
    let (app, dir) = test_app(db);
    assert!(!dir.path().join("robots.txt").exists());
    let (status, headers, body) = get(&app, "/robots.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/plain"));
    assert_eq!(body, "User-agent: *\nDisallow: /\n");
}

#[sqlx::test(migrations = "./migrations")]
async fn robots_route_wins_over_a_static_file(db: PgPool) {
    let (app, dir) = test_app(db);
    std::fs::write(dir.path().join("robots.txt"), "User-agent: *\nAllow: /\n").unwrap();
    let (_, _, body) = get(&app, "/robots.txt").await;
    assert_eq!(body, "User-agent: *\nDisallow: /\n");
}

/// The LLM docs are public, have the right content type and noindex, and the SPA fallback does not shadow them.
#[sqlx::test(migrations = "./migrations")]
async fn serves_the_llm_docs(db: PgPool) {
    let (app, _dir) = test_app(db);
    for (path, content_type) in DOC_ROUTES {
        let (status, headers, body) = get(&app, path).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        assert_eq!(headers[header::CONTENT_TYPE], *content_type, "{path}");
        assert_eq!(headers["x-robots-tag"], "noindex, nofollow", "{path}");
        assert!(!body.contains("<title>spa</title>"), "{path} is shadowed by the SPA");
        assert!(body.len() > 500, "{path} is empty");
    }
    let (_, _, full) = get(&app, "/llms-full.txt").await;
    assert!(full.starts_with("# Schematic"));
    let (_, _, language) = get(&app, "/docs/language.md").await;
    assert!(language.starts_with("# The Schematic schema language"));
}

/// Every link of `/llms.txt` is on the same host and resolves.
#[sqlx::test(migrations = "./migrations")]
async fn llms_txt_links_resolve(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (_, _, index) = get(&app, "/llms.txt").await;
    let mut links = Vec::new();
    for line in index.lines().filter(|l| l.starts_with("- [")) {
        let start = line.find("](").expect("markdown link") + 2;
        links.push(line[start..start + line[start..].find(')').unwrap()].to_owned());
    }
    assert!(links.len() >= 5, "{links:?}");
    for link in links {
        assert!(link.starts_with('/'), "{link} must be an absolute path on the same host");
        let (status, headers, body) = get(&app, &link).await;
        assert_eq!(status, StatusCode::OK, "{link}");
        assert!(!body.contains("<title>spa</title>"), "{link} is shadowed by the SPA");
        assert_eq!(headers["x-robots-tag"], "noindex, nofollow", "{link}");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn docs_page_links_the_llm_docs(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (_, _, body) = get(&app, "/api/docs").await;
    assert!(body.contains("/llms.txt") && body.contains("/llms-full.txt"));
}
