mod auth;
mod files;
mod health;
mod members;
mod projects;
mod revisions;
mod share;

use axum::routing::get;
use axum::{Router, middleware};

use crate::AppState;
use crate::error::ApiError;

/// All `/api` routes. Later modules (auth, projects, revisions) are merged here.
pub fn api() -> Router<AppState> {
    Router::new()
        .route("/health", get(health::health))
        .route("/version", get(health::version))
        .nest("/auth", auth::routes())
        .nest("/projects", projects::routes())
        .nest("/projects/{id}/files", files::routes())
        .nest("/projects/{id}/revisions", revisions::routes())
        .nest("/projects/{id}/members", members::routes())
        .nest("/projects/{id}/share-links", share::link_routes())
        .nest("/share", share::routes())
        .fallback(not_found)
        .layer(middleware::from_fn(crate::auth::same_origin_only))
}

async fn not_found() -> ApiError {
    ApiError::not_found("no such API route")
}
