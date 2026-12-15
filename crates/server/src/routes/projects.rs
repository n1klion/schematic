use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::AppState;
use crate::access::{Role, project_access};
use crate::auth::CurrentUser;
use crate::auth::{MaybeUser, SessionUser};
use crate::error::ApiError;
use crate::extract::{J, P, ShareToken};

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(list).post(create)).route("/{id}", get(show).patch(update).delete(remove))
}

/// Default name of the first file of a new project.
pub const FIRST_FILE: &str = "schema.schm";

fn clean_name(name: &str) -> Result<String, ApiError> {
    let name = name.trim();
    if !(1..=100).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err(ApiError::BadRequest("name must be 1 to 100 characters".into()));
    }
    Ok(name.to_owned())
}

fn clean_description(description: &str) -> Result<String, ApiError> {
    let description = description.trim();
    if description.chars().count() > 2000 {
        return Err(ApiError::BadRequest("description must be at most 2000 characters".into()));
    }
    Ok(description.to_owned())
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct ListItem {
    id: Uuid,
    name: String,
    description: String,
    role: Role,
    member_count: i64,
    file_count: i64,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    updated_at: OffsetDateTime,
}

async fn list(State(state): State<AppState>, CurrentUser(user): CurrentUser) -> Result<Json<Vec<ListItem>>, ApiError> {
    let allowed: Option<&[Uuid]> = user.via.as_ref().and_then(|t| t.project_ids.as_deref());
    let mut items: Vec<ListItem> = sqlx::query_as(
        "select p.id, p.name, p.description, m.role, p.created_at, p.updated_at, \
                (select count(*) from project_members where project_id = p.id) as member_count, \
                (select count(*) from files where project_id = p.id) as file_count \
         from projects p join project_members m on m.project_id = p.id and m.user_id = $1 \
         where p.deleted_at is null and ($2::uuid[] is null or p.id = any($2)) \
         order by p.updated_at desc, p.id desc",
    )
    .bind(user.id)
    .bind(allowed)
    .fetch_all(&state.db)
    .await?;
    if let Some(token) = &user.via {
        items.iter_mut().for_each(|i| i.role = i.role.min(token.cap()));
    }
    Ok(Json(items))
}

#[derive(Deserialize)]
struct Create {
    name: String,
    #[serde(default)]
    description: String,
}

/// Creating a project is for signed-in sessions only: a token cannot own what it creates.
async fn create(
    State(state): State<AppState>,
    SessionUser(user): SessionUser,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let name = clean_name(&body.name)?;
    let description = clean_description(&body.description)?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    let (created_at, updated_at): (OffsetDateTime, OffsetDateTime) = sqlx::query_as(
        "insert into projects (id, name, description, created_by) values ($1, $2, $3, $4) \
         returning created_at, updated_at",
    )
    .bind(id)
    .bind(&name)
    .bind(&description)
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("insert into project_members (project_id, user_id, role) values ($1, $2, 'owner')")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("insert into files (id, project_id, path, updated_by) values ($1, $2, $3, $4)")
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(FIRST_FILE)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let project = json!({ "id": id, "name": name, "description": description, "role": Role::Owner,
        "created_at": fmt(created_at), "updated_at": fmt(updated_at) });
    Ok((StatusCode::CREATED, Json(project)))
}

fn fmt(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

async fn show(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let mut value = serde_json::to_value(&access.project).map_err(|e| ApiError::Internal(e.into()))?;
    value["role"] = json!(access.role);
    let (latest, unpublished) = super::revisions::status(&mut *state.db.acquire().await?, id).await?;
    value["latest_revision"] = json!(latest);
    value["has_unpublished_changes"] = json!(unpublished);
    Ok(Json(value))
}

#[derive(Deserialize)]
struct Update {
    name: Option<String>,
    description: Option<String>,
}

async fn update(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Update>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    let name = body.name.as_deref().map(clean_name).transpose()?;
    let description = body.description.as_deref().map(clean_description).transpose()?;
    let project: crate::access::Project = sqlx::query_as(
        "update projects set name = coalesce($2, name), description = coalesce($3, description), updated_at = now() \
         where id = $1 returning id, name, description, created_at, updated_at",
    )
    .bind(id)
    .bind(name)
    .bind(description)
    .fetch_one(&state.db)
    .await?;
    let mut value = serde_json::to_value(&project).map_err(|e| ApiError::Internal(e.into()))?;
    value["role"] = json!(access.role);
    Ok(Json(value))
}

async fn remove(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<StatusCode, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Owner)?;
    sqlx::query("update projects set deleted_at = now() where id = $1").bind(id).execute(&state.db).await?;
    Ok(StatusCode::NO_CONTENT)
}
