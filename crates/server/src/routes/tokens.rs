//! Personal API tokens: list, create (the token is shown once) and revoke. Cookie sessions only: a token can
//! never create or revoke tokens.

use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use super::files::rfc3339;
use crate::AppState;
use crate::auth::{SessionUser, TOKEN_PREFIX, new_api_token, token_hash};
use crate::error::ApiError;
use crate::extract::{J, P};

/// Active (not revoked, not expired) tokens one user may hold.
pub const MAX_ACTIVE: i64 = 50;
const MAX_PROJECTS: usize = 100;
const SCOPES: [&str; 3] = ["read", "comment", "write"];

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(list).post(create)).route("/{id}", delete(revoke))
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    name: String,
    prefix: String,
    scopes: Vec<String>,
    project_ids: Option<Vec<Uuid>>,
    created_at: OffsetDateTime,
    last_used_at: Option<OffsetDateTime>,
    expires_at: Option<OffsetDateTime>,
    revoked: bool,
}

impl Row {
    fn json(&self, names: &HashMap<Uuid, String>) -> Value {
        let projects = self.project_ids.as_ref().map(|ids| {
            ids.iter()
                .map(|id| json!({ "id": id, "name": names.get(id).cloned().unwrap_or_default() }))
                .collect::<Vec<_>>()
        });
        json!({
            "id": self.id,
            "name": self.name,
            "prefix": self.prefix,
            "scopes": self.scopes,
            "projects": projects,
            "created_at": rfc3339(self.created_at),
            "last_used_at": self.last_used_at.map(rfc3339),
            "expires_at": self.expires_at.map(rfc3339),
            "revoked": self.revoked,
        })
    }
}

const SELECT: &str = "select id, name, prefix, scopes, project_ids, created_at, last_used_at, expires_at, \
                      revoked_at is not null as revoked from api_tokens";

async fn project_names(db: &PgPool, rows: &[Row]) -> Result<HashMap<Uuid, String>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().flat_map(|r| r.project_ids.iter().flatten().copied()).collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let names: Vec<(Uuid, String)> =
        sqlx::query_as("select id, name from projects where id = any($1)").bind(&ids).fetch_all(db).await?;
    Ok(names.into_iter().collect())
}

async fn list(State(state): State<AppState>, SessionUser(user): SessionUser) -> Result<Json<Vec<Value>>, ApiError> {
    let rows: Vec<Row> = sqlx::query_as(&format!("{SELECT} where user_id = $1 order by created_at desc, id desc"))
        .bind(user.id)
        .fetch_all(&state.db)
        .await?;
    let names = project_names(&state.db, &rows).await?;
    Ok(Json(rows.iter().map(|r| r.json(&names)).collect()))
}

#[derive(Deserialize)]
struct Create {
    name: String,
    #[serde(default)]
    scopes: Vec<String>,
    project_ids: Option<Vec<Uuid>>,
    expires_in_days: Option<i64>,
}

/// `read` is always part of the result; the order is read, comment, write.
fn clean_scopes(scopes: &[String]) -> Result<Vec<String>, ApiError> {
    if let Some(bad) = scopes.iter().find(|s| !SCOPES.contains(&s.as_str())) {
        return Err(ApiError::BadRequest(format!("unknown scope {bad:?}: use read, comment or write")));
    }
    Ok(SCOPES.iter().filter(|s| **s == "read" || scopes.iter().any(|x| x == *s)).map(|s| (*s).to_owned()).collect())
}

async fn create(
    State(state): State<AppState>,
    SessionUser(user): SessionUser,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let name = body.name.trim();
    if !(1..=100).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err(ApiError::BadRequest("name must be 1 to 100 characters".into()));
    }
    let scopes = clean_scopes(&body.scopes)?;
    if body.expires_in_days.is_some_and(|d| !(1..=3650).contains(&d)) {
        return Err(ApiError::BadRequest("expires_in_days must be 1 to 3650".into()));
    }
    let project_ids = match body.project_ids {
        None => None,
        Some(ids) => {
            let mut ids = ids;
            ids.sort();
            ids.dedup();
            if ids.is_empty() || ids.len() > MAX_PROJECTS {
                return Err(ApiError::BadRequest(format!(
                    "project_ids must list 1 to {MAX_PROJECTS} projects (leave it out for all projects)"
                )));
            }
            let known: i64 = sqlx::query_scalar(
                "select count(*) from project_members m join projects p on p.id = m.project_id \
                 where m.user_id = $1 and p.deleted_at is null and p.id = any($2)",
            )
            .bind(user.id)
            .bind(&ids)
            .fetch_one(&state.db)
            .await?;
            if known != ids.len() as i64 {
                return Err(ApiError::BadRequest("project_ids: some projects do not exist or are not yours".into()));
            }
            Some(ids)
        }
    };

    let raw = new_api_token();
    let prefix: String = raw[TOKEN_PREFIX.len()..].chars().take(8).collect();
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    // Serializes concurrent creations of one user, so the limit below cannot be exceeded.
    sqlx::query("select id from users where id = $1 for update").bind(user.id).execute(&mut *tx).await?;
    let active: i64 = sqlx::query_scalar(
        "select count(*) from api_tokens where user_id = $1 and revoked_at is null \
         and (expires_at is null or expires_at > now())",
    )
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    if active >= MAX_ACTIVE {
        return Err(ApiError::Conflict(format!("at most {MAX_ACTIVE} active tokens: revoke one first")));
    }
    sqlx::query(
        "insert into api_tokens (id, user_id, name, token_hash, prefix, scopes, project_ids, expires_at) \
         values ($1, $2, $3, $4, $5, $6, $7, \
                 case when $8::bigint is null then null else now() + make_interval(days => $8::int) end)",
    )
    .bind(id)
    .bind(user.id)
    .bind(name)
    .bind(token_hash(&raw))
    .bind(&prefix)
    .bind(&scopes)
    .bind(&project_ids)
    .bind(body.expires_in_days)
    .execute(&mut *tx)
    .await?;
    let row: Row = sqlx::query_as(&format!("{SELECT} where id = $1")).bind(id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let names = project_names(&state.db, std::slice::from_ref(&row)).await?;
    let mut value = row.json(&names);
    value["token"] = json!(raw);
    Ok((StatusCode::CREATED, Json(value)))
}

async fn revoke(
    State(state): State<AppState>,
    SessionUser(user): SessionUser,
    P(id): P<Uuid>,
) -> Result<StatusCode, ApiError> {
    let done =
        sqlx::query("update api_tokens set revoked_at = coalesce(revoked_at, now()) where id = $1 and user_id = $2")
            .bind(id)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found("token not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}
