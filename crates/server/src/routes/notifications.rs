//! The notification inbox of the signed-in user: list, unread counter, mark as read.

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::AppState;
use crate::auth::{CurrentUser, SessionUser};
use crate::error::ApiError;
use crate::extract::{J, Q};
use crate::notifications::{Item, select, unread_count, unread_count_in, unread_message};

const DEFAULT_LIMIT: i64 = 30;
const MAX_LIMIT: i64 = 100;
const MAX_IDS: usize = 500;

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(list)).route("/unread_count", get(unread)).route("/read", post(mark_read))
}

#[derive(Deserialize)]
struct ListQuery {
    #[serde(default)]
    unread_only: bool,
    /// A notification id or an RFC 3339 timestamp; only older notifications are returned.
    before: Option<String>,
    limit: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Q(query): Q<ListQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(ApiError::BadRequest(format!("limit must be 1 to {MAX_LIMIT}")));
    }
    // The cursor is a (created_at, id) pair; a bare timestamp uses the largest possible id.
    let (before_at, before_id): (Option<OffsetDateTime>, Option<Uuid>) = match query.before.as_deref() {
        None => (None, None),
        Some(raw) => match Uuid::parse_str(raw) {
            Ok(id) => {
                let at: Option<OffsetDateTime> =
                    sqlx::query_scalar("select created_at from notifications where id = $1 and user_id = $2")
                        .bind(id)
                        .bind(user.id)
                        .fetch_optional(&state.db)
                        .await?;
                (Some(at.ok_or_else(|| ApiError::BadRequest("before: no such notification".into()))?), Some(id))
            }
            Err(_) => {
                let at = OffsetDateTime::parse(raw, &Rfc3339)
                    .map_err(|_| ApiError::BadRequest("before must be a notification id or an RFC 3339 time".into()))?;
                (Some(at), Some(Uuid::nil()))
            }
        },
    };
    let allowed = user.via.as_ref().and_then(|t| t.project_ids.as_deref());
    let rows: Vec<Item> = sqlx::query_as(&format!(
        "{} where n.user_id = $1 and (not $2 or n.read_at is null) \
         and ($3::timestamptz is null or (n.created_at, n.id) < ($3, $4)) \
         and ($6::uuid[] is null or n.project_id = any($6)) \
         order by n.created_at desc, n.id desc limit $5",
        select()
    ))
    .bind(user.id)
    .bind(query.unread_only)
    .bind(before_at)
    .bind(before_id)
    .bind(limit)
    .bind(allowed)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.iter().map(Item::to_json).collect()))
}

async fn unread(State(state): State<AppState>, CurrentUser(user): CurrentUser) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "count": unread_count_in(&state.db, user.id, user.via.as_ref().and_then(|t| t.project_ids.as_deref())).await?
    })))
}

#[derive(Deserialize)]
struct MarkRead {
    ids: Option<Vec<Uuid>>,
    #[serde(default)]
    all: bool,
    project_id: Option<Uuid>,
}

async fn mark_read(
    State(state): State<AppState>,
    SessionUser(user): SessionUser,
    J(body): J<MarkRead>,
) -> Result<StatusCode, ApiError> {
    match (&body.ids, body.all) {
        (Some(ids), false) if ids.len() <= MAX_IDS => {}
        (Some(_), false) => return Err(ApiError::BadRequest(format!("at most {MAX_IDS} ids"))),
        (None, true) => {}
        _ => return Err(ApiError::BadRequest("send either ids or all: true".into())),
    }
    sqlx::query(
        "update notifications set read_at = now() \
         where user_id = $1 and read_at is null and ($2::uuid[] is null or id = any($2)) \
           and ($3::uuid is null or project_id = $3)",
    )
    .bind(user.id)
    .bind(body.ids.as_deref())
    .bind(body.project_id)
    .execute(&state.db)
    .await?;
    // Other tabs of the user show the counter too.
    state.hub.send_json(user.id, &unread_message(unread_count(&state.db, user.id).await?));
    Ok(StatusCode::NO_CONTENT)
}
