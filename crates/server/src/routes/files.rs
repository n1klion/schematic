use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use schematic_core::layout::Layout;
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use super::comments;
use crate::AppState;
use crate::access::{Role, project_access};
use crate::auth::{MaybeUser, agent_json};
use crate::error::ApiError;
use crate::events::{Changed, Event, emit};
use crate::extract::{J, P, ShareToken};

/// Largest schema text accepted (the target schema is about 12 MB).
pub const MAX_TEXT: usize = 16 * 1024 * 1024;
/// Request body limit of the routes that carry text: the text plus layout and JSON escaping overhead.
pub(super) const MAX_BODY: usize = 48 * 1024 * 1024;
const MAX_LAYOUT: usize = 8 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create).layer(DefaultBodyLimit::max(MAX_BODY)))
        .route("/{file_id}", get(show).put(save).patch(rename).delete(remove).layer(DefaultBodyLimit::max(MAX_BODY)))
}

pub fn validate_path(path: &str) -> Result<(), ApiError> {
    let bad = |m: &str| Err(ApiError::BadRequest(format!("invalid path: {m}")));
    if !(1..=200).contains(&path.chars().count()) {
        return bad("1 to 200 characters");
    }
    if !path.ends_with(".schm") {
        return bad("must end with .schm");
    }
    if path.starts_with('/') || path.ends_with('/') || path.contains("//") {
        return bad("no leading, trailing or doubled slashes");
    }
    if path.contains('\\') {
        return bad("no backslashes");
    }
    if path.split('/').any(|s| s == ".." || s == ".") || path.contains("..") {
        return bad("no '..'");
    }
    if path.chars().any(char::is_control) {
        return bad("no control characters");
    }
    if path.rsplit('/').next().is_some_and(|name| name == ".schm") {
        return bad("the file name is empty");
    }
    Ok(())
}

pub(super) fn validate_text(text: &str) -> Result<(), ApiError> {
    if text.len() > MAX_TEXT {
        return Err(ApiError::BadRequest("text is larger than 16 MiB".into()));
    }
    Ok(())
}

pub(super) fn validate_layout(layout: &str) -> Result<(), ApiError> {
    if layout.len() > MAX_LAYOUT {
        return Err(ApiError::BadRequest("layout is larger than 8 MiB".into()));
    }
    if !layout.is_empty() {
        if !layout.trim_start().starts_with('{') {
            return Err(ApiError::BadRequest("invalid layout: expected a JSON object".into()));
        }
        Layout::from_json(layout).map_err(|e| ApiError::BadRequest(format!("invalid layout: {e}")))?;
    }
    Ok(())
}

/// Parses the text off the async threads (a large schema takes a while) and returns the diagnostics as JSON.
pub(super) async fn diagnostics(text: String) -> Result<Value, ApiError> {
    tokio::task::spawn_blocking(move || serde_json::to_value(&schematic_core::parse(&text).diagnostics))
        .await
        .map_err(|e| ApiError::Internal(e.into()))?
        .map_err(|e| ApiError::Internal(e.into()))
}

pub(super) fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

fn unique_path(e: sqlx::Error) -> ApiError {
    match e {
        sqlx::Error::Database(d) if d.is_unique_violation() => {
            ApiError::Conflict("a file with this path exists".into())
        }
        e => e.into(),
    }
}

async fn touch_project(state: &AppState, project_id: Uuid) -> Result<(), ApiError> {
    sqlx::query("update projects set updated_at = now() where id = $1").bind(project_id).execute(&state.db).await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct ListItem {
    id: Uuid,
    path: String,
    version: i64,
    updated_at: OffsetDateTime,
    updated_by: Option<String>,
    agent_id: Option<Uuid>,
    agent_name: Option<String>,
}

impl ListItem {
    fn to_json(&self) -> Value {
        json!({ "id": self.id, "path": self.path, "version": self.version, "updated_at": rfc3339(self.updated_at),
            "updated_by": self.updated_by, "agent": agent_json(self.agent_id, self.agent_name.clone()) })
    }
}

async fn list(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Vec<Value>>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let items: Vec<ListItem> = sqlx::query_as(
        "select f.id, f.path, f.version, f.updated_at, u.name as updated_by, \
                f.updated_by_token_id as agent_id, k.name as agent_name \
         from files f left join users u on u.id = f.updated_by \
         left join api_tokens k on k.id = f.updated_by_token_id where f.project_id = $1 order by f.path",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(items.iter().map(ListItem::to_json).collect()))
}

#[derive(Deserialize)]
struct Create {
    path: String,
    #[serde(default)]
    text: String,
}

async fn create(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    validate_path(&body.path)?;
    validate_text(&body.text)?;
    let file_id = Uuid::now_v7();
    let (version, updated_at): (i64, OffsetDateTime) = sqlx::query_as(
        "insert into files (id, project_id, path, text, updated_by, updated_by_token_id) \
         values ($1, $2, $3, $4, $5, $6) \
         returning version, updated_at",
    )
    .bind(file_id)
    .bind(id)
    .bind(&body.path)
    .bind(&body.text)
    .bind(user.as_ref().map(|u| u.id))
    .bind(user.as_ref().and_then(|u| u.token_id()))
    .fetch_one(&state.db)
    .await
    .map_err(unique_path)?;
    touch_project(&state, id).await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    let diagnostics = diagnostics(body.text).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": file_id, "path": body.path, "version": version, "updated_at": rfc3339(updated_at),
            "diagnostics": diagnostics })),
    ))
}

#[derive(sqlx::FromRow)]
struct FileRow {
    id: Uuid,
    path: String,
    text: String,
    layout: String,
    version: i64,
    updated_at: OffsetDateTime,
    updated_by: Option<String>,
    agent_id: Option<Uuid>,
    agent_name: Option<String>,
}

async fn show(
    State(state): State<AppState>,
    P((id, file_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let f: FileRow = sqlx::query_as(
        "select f.id, f.path, f.text, f.layout, f.version, f.updated_at, u.name as updated_by, \
                f.updated_by_token_id as agent_id, k.name as agent_name \
         from files f left join users u on u.id = f.updated_by \
         left join api_tokens k on k.id = f.updated_by_token_id where f.id = $1 and f.project_id = $2",
    )
    .bind(file_id)
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::not_found("file not found"))?;
    let diagnostics = diagnostics(f.text.clone()).await?;
    Ok(Json(json!({ "id": f.id, "path": f.path, "text": f.text, "layout": f.layout, "version": f.version,
        "updated_at": rfc3339(f.updated_at), "updated_by": f.updated_by, "agent": agent_json(f.agent_id, f.agent_name),
        "diagnostics": diagnostics })))
}

#[derive(Deserialize)]
struct Save {
    text: Option<String>,
    layout: Option<String>,
    base_version: i64,
}

async fn save(
    State(state): State<AppState>,
    P((id, file_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Save>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    if let Some(text) = &body.text {
        validate_text(text)?;
    }
    if let Some(layout) = &body.layout {
        validate_layout(layout)?;
    }
    let text_changed = body.text.is_some();
    let mut tx = state.db.begin().await?;
    // With threads on the file a text change has to move their anchors, which needs the old text (the row is
    // locked until commit). Files without threads never pay for the second parse.
    let old_text: Option<String> = match &body.text {
        Some(_) if comments::has_threads(&mut tx, file_id).await? => {
            sqlx::query_scalar("select text from files where id = $1 and project_id = $2 for update")
                .bind(file_id)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?
        }
        _ => None,
    };
    let updated: Option<(i64, OffsetDateTime)> = sqlx::query_as(
        "update files set text = coalesce($4, text), layout = coalesce($5, layout), version = version + 1, \
                updated_at = now(), updated_by = $6, updated_by_token_id = $7 \
         where id = $1 and project_id = $2 and version = $3 returning version, updated_at",
    )
    .bind(file_id)
    .bind(id)
    .bind(body.base_version)
    .bind(&body.text)
    .bind(&body.layout)
    .bind(user.as_ref().map(|u| u.id))
    .bind(user.as_ref().and_then(|u| u.token_id()))
    .fetch_optional(&mut *tx)
    .await?;
    let Some((version, updated_at)) = updated else {
        drop(tx);
        let current: Option<i64> = sqlx::query_scalar("select version from files where id = $1 and project_id = $2")
            .bind(file_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
        return Err(match current {
            Some(current) => ApiError::StaleVersion(current),
            None => ApiError::not_found("file not found"),
        });
    };
    // Layout-only saves (every table drag) skip re-parsing a possibly large text: `diagnostics` is null then.
    let diagnostics = match (body.text, old_text) {
        (Some(text), Some(old)) => Some(comments::follow_renames(&mut tx, file_id, old, text).await?),
        (Some(text), None) => Some(diagnostics(text).await?),
        (None, _) => None,
    };
    tx.commit().await?;
    touch_project(&state, id).await?;
    if text_changed {
        emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    }
    Ok(Json(json!({ "version": version, "updated_at": rfc3339(updated_at), "diagnostics": diagnostics })))
}

#[derive(Deserialize)]
struct Rename {
    path: String,
}

async fn rename(
    State(state): State<AppState>,
    P((id, file_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Rename>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    validate_path(&body.path)?;
    let mut tx = state.db.begin().await?;
    let updated: Option<(OffsetDateTime,)> = sqlx::query_as(
        "update files set path = $3, updated_at = now(), updated_by = $4, updated_by_token_id = $5 \
         where id = $1 and project_id = $2 \
         returning updated_at",
    )
    .bind(file_id)
    .bind(id)
    .bind(&body.path)
    .bind(user.as_ref().map(|u| u.id))
    .bind(user.as_ref().and_then(|u| u.token_id()))
    .fetch_optional(&mut *tx)
    .await
    .map_err(unique_path)?;
    let (updated_at,) = updated.ok_or_else(|| ApiError::not_found("file not found"))?;
    // Threads remember the path for the time after the file is deleted.
    sqlx::query("update comment_threads set file_path = $2 where file_id = $1")
        .bind(file_id)
        .bind(&body.path)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    touch_project(&state, id).await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    Ok(Json(json!({ "id": file_id, "path": body.path, "updated_at": rfc3339(updated_at) })))
}

async fn remove(
    State(state): State<AppState>,
    P((id, file_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<StatusCode, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    let done = sqlx::query("delete from files where id = $1 and project_id = $2")
        .bind(file_id)
        .bind(id)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found("file not found"));
    }
    touch_project(&state, id).await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    Ok(StatusCode::NO_CONTENT)
}
