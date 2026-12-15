use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};

use crate::AppState;
use crate::error::ApiError;

pub async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    match sqlx::query("select 1").execute(&state.db).await {
        Ok(_) => Ok(Json(json!({ "status": "ok", "db": "ok" }))),
        Err(err) => {
            tracing::error!("health check: database error: {err}");
            Err(ApiError::Unavailable("database is not reachable".into()))
        }
    }
}

pub async fn version() -> Json<Value> {
    Json(json!({ "server": env!("CARGO_PKG_VERSION"), "core": schematic_core::VERSION }))
}
