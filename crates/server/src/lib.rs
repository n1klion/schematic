//! Schematic server: the REST API and the single-page app served by one binary.

pub mod access;
pub mod auth;
pub mod blocking;
pub mod config;
pub mod error;
pub mod events;
mod extract;
pub mod hub;
pub mod notifications;
mod routes;

use std::time::Duration;

use axum::Router;
use axum::http::{HeaderName, HeaderValue, header};
use axum::response::IntoResponse;
use axum::routing::get;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;

pub use config::Config;
pub use routes::{DOC_ROUTES, OPENAPI, ROUTES};

/// Served by the server itself, so crawlers are turned away even when `STATIC_DIR` has no `robots.txt`.
const ROBOTS_TXT: &str = "User-agent: *\nDisallow: /\n";

async fn robots() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], ROBOTS_TXT)
}

/// Shared state of all handlers.
#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Config,
    /// Open WebSockets of this process (see `hub.rs`).
    pub hub: hub::Hub,
}

impl AppState {
    pub fn new(db: PgPool, config: Config) -> Self {
        Self { db, config, hub: hub::Hub::new() }
    }
}

/// Connects to Postgres and applies the embedded migrations.
pub async fn connect_db(database_url: &str) -> anyhow::Result<PgPool> {
    let db =
        PgPoolOptions::new().max_connections(10).acquire_timeout(Duration::from_secs(5)).connect(database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;
    Ok(db)
}

/// Builds the whole application: `/api/*` routes and the SPA for everything else.
pub fn app(state: AppState) -> Router {
    let index = state.config.static_dir.join("index.html");
    let no_cache = SetResponseHeaderLayer::if_not_present(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    let spa = ServeDir::new(&state.config.static_dir).fallback(ServeFile::new(index));
    // Hashed build output never changes, so it can be cached for a year.
    let immutable = SetResponseHeaderLayer::overriding(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    let assets = Router::new().fallback_service(ServeDir::new(state.config.static_dir.join("assets"))).layer(immutable);

    Router::new()
        .nest("/api", routes::api())
        .nest_service("/assets", assets)
        .route("/robots.txt", get(robots))
        .merge(routes::llm_docs())
        .fallback_service(spa)
        .layer(no_cache)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        // Outermost, so it is on every response: API, SPA, assets, errors and 404s.
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static("noindex, nofollow"),
        ))
        .with_state(state)
}
