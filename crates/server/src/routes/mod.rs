mod auth;
mod comments;
mod export;
mod files;
mod health;
mod llms;
mod members;
mod notifications;
mod openapi;
mod projects;
mod proposals;
mod revisions;
mod share;
mod tokens;
mod ws;

use axum::routing::get;
use axum::{Router, middleware};

use crate::AppState;
use crate::error::ApiError;

/// All `/api` routes. Later modules (auth, projects, revisions) are merged here.
pub fn api() -> Router<AppState> {
    Router::new()
        .route("/health", get(health::health))
        .route("/version", get(health::version))
        .route("/openapi.json", get(openapi::spec))
        .route("/docs", get(openapi::docs))
        .nest("/auth", auth::routes())
        .nest("/projects", projects::routes())
        .nest("/projects/{id}/files", files::routes())
        .nest("/projects/{id}/export", export::routes())
        .nest("/projects/{id}/revisions", revisions::routes())
        .nest("/projects/{id}/proposals", proposals::routes())
        .nest("/projects/{id}/comments", comments::routes())
        .nest("/projects/{id}/members", members::routes())
        .nest("/projects/{id}/share-links", share::link_routes())
        .nest("/share", share::routes())
        .nest("/notifications", notifications::routes())
        .nest("/tokens", tokens::routes())
        .merge(ws::routes())
        .fallback(not_found)
        .layer(middleware::from_fn(crate::auth::same_origin_only))
}

async fn not_found() -> ApiError {
    ApiError::not_found("no such API route")
}

pub use llms::DOC_ROUTES;
pub use openapi::SPEC as OPENAPI;

/// The documentation routes for LLMs, served at the top level (not under `/api`).
pub fn llm_docs() -> Router<AppState> {
    llms::routes()
}

/// Every `(method, path)` the router serves, in OpenAPI path syntax. Tests check that the OpenAPI document
/// describes exactly these and that the router really answers on each of them; add new routes here too.
pub const ROUTES: &[(&str, &str)] = &[
    ("get", "/api/health"),
    ("get", "/api/version"),
    ("get", "/api/openapi.json"),
    ("get", "/api/docs"),
    ("post", "/api/auth/signup"),
    ("post", "/api/auth/login"),
    ("post", "/api/auth/logout"),
    ("get", "/api/auth/me"),
    ("get", "/api/projects"),
    ("post", "/api/projects"),
    ("get", "/api/projects/{id}"),
    ("patch", "/api/projects/{id}"),
    ("delete", "/api/projects/{id}"),
    ("get", "/api/projects/{id}/files"),
    ("post", "/api/projects/{id}/files"),
    ("get", "/api/projects/{id}/files/{file_id}"),
    ("put", "/api/projects/{id}/files/{file_id}"),
    ("patch", "/api/projects/{id}/files/{file_id}"),
    ("delete", "/api/projects/{id}/files/{file_id}"),
    ("get", "/api/projects/{id}/export"),
    ("get", "/api/projects/{id}/revisions"),
    ("post", "/api/projects/{id}/revisions"),
    ("get", "/api/projects/{id}/revisions/{number}"),
    ("get", "/api/projects/{id}/revisions/{number}/file"),
    ("get", "/api/projects/{id}/revisions/{number}/diff"),
    ("post", "/api/projects/{id}/revisions/{number}/restore"),
    ("get", "/api/projects/{id}/proposals"),
    ("post", "/api/projects/{id}/proposals"),
    ("get", "/api/projects/{id}/proposals/{number}"),
    ("put", "/api/projects/{id}/proposals/{number}"),
    ("get", "/api/projects/{id}/proposals/{number}/file"),
    ("get", "/api/projects/{id}/proposals/{number}/diff"),
    ("post", "/api/projects/{id}/proposals/{number}/apply"),
    ("post", "/api/projects/{id}/proposals/{number}/reject"),
    ("post", "/api/projects/{id}/proposals/{number}/withdraw"),
    ("get", "/api/projects/{id}/comments"),
    ("post", "/api/projects/{id}/comments"),
    ("get", "/api/projects/{id}/comments/counts"),
    ("post", "/api/projects/{id}/comments/{thread_id}/replies"),
    ("patch", "/api/projects/{id}/comments/{thread_id}/{comment_id}"),
    ("delete", "/api/projects/{id}/comments/{thread_id}/{comment_id}"),
    ("post", "/api/projects/{id}/comments/{thread_id}/resolve"),
    ("post", "/api/projects/{id}/comments/{thread_id}/reopen"),
    ("get", "/api/projects/{id}/members"),
    ("post", "/api/projects/{id}/members"),
    ("patch", "/api/projects/{id}/members/{user_id}"),
    ("delete", "/api/projects/{id}/members/{user_id}"),
    ("get", "/api/projects/{id}/share-links"),
    ("post", "/api/projects/{id}/share-links"),
    ("delete", "/api/projects/{id}/share-links/{link_id}"),
    ("get", "/api/share/{token}"),
    ("post", "/api/share/{token}/join"),
    ("get", "/api/notifications"),
    ("get", "/api/notifications/unread_count"),
    ("post", "/api/notifications/read"),
    ("get", "/api/tokens"),
    ("post", "/api/tokens"),
    ("delete", "/api/tokens/{id}"),
    ("get", "/api/ws"),
];

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    fn spec() -> serde_json::Value {
        serde_json::from_str(OPENAPI).expect("openapi.json is valid JSON")
    }

    #[test]
    fn spec_is_openapi_3_1() {
        assert!(spec()["openapi"].as_str().is_some_and(|v| v.starts_with("3.1.")));
    }

    #[test]
    fn spec_describes_exactly_the_routes() {
        let spec = spec();
        let mut documented = BTreeSet::new();
        for (path, item) in spec["paths"].as_object().unwrap() {
            for method in item.as_object().unwrap().keys() {
                documented.insert((method.clone(), path.clone()));
            }
        }
        let routed: BTreeSet<_> = ROUTES.iter().map(|(m, p)| (m.to_string(), p.to_string())).collect();
        assert_eq!(routed.len(), ROUTES.len(), "duplicate entries in ROUTES");
        assert_eq!(documented, routed, "openapi.json and ROUTES disagree");
    }

    #[test]
    fn operations_have_id_and_success_response() {
        let spec = spec();
        let mut ids = BTreeSet::new();
        for (path, item) in spec["paths"].as_object().unwrap() {
            for (method, op) in item.as_object().unwrap() {
                let id = op["operationId"].as_str().unwrap_or_else(|| panic!("{method} {path}: no operationId"));
                assert!(ids.insert(id.to_owned()), "duplicate operationId {id}");
                let ok = op["responses"].as_object().unwrap().keys().any(|c| c.starts_with('2') || c == "101");
                assert!(ok, "{method} {path}: no 2xx response");
            }
        }
    }

    #[test]
    fn local_refs_resolve() {
        fn walk(spec: &serde_json::Value, v: &serde_json::Value) {
            match v {
                serde_json::Value::Object(map) => {
                    if let Some(r) = map.get("$ref").and_then(|r| r.as_str()) {
                        let target = r.strip_prefix('#').expect("local ref");
                        assert!(spec.pointer(target).is_some(), "dangling $ref {r}");
                    }
                    map.values().for_each(|x| walk(spec, x));
                }
                serde_json::Value::Array(items) => items.iter().for_each(|x| walk(spec, x)),
                _ => {}
            }
        }
        let spec = spec();
        walk(&spec, &spec);
    }
}
