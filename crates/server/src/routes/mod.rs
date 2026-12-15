mod health;

use axum::Router;
use axum::routing::get;

use crate::AppState;
use crate::error::ApiError;

/// All `/api` routes. Later modules (auth, projects, revisions) are merged here.
pub fn api() -> Router<AppState> {
    Router::new().route("/health", get(health::health)).route("/version", get(health::version)).fallback(not_found)
}

async fn not_found() -> ApiError {
    ApiError::not_found("no such API route")
}
