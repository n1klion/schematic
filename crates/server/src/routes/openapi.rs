//! The OpenAPI document and the human-readable page that renders it.

use axum::http::header;
use axum::response::{Html, IntoResponse};

/// The hand-written OpenAPI 3.1 document, kept in sync with the router by tests.
pub const SPEC: &str = include_str!("../../openapi.json");

const DOCS: &str = include_str!("docs.html");

pub async fn spec() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "application/json")], SPEC)
}

pub async fn docs() -> Html<&'static str> {
    Html(DOCS)
}
