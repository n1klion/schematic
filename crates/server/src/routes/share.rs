use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::AppState;
use crate::access::{Role, project_access};
use crate::auth::{self, MaybeUser, SessionUser, token_hash};
use crate::error::ApiError;
use crate::extract::{J, P, ShareToken};

/// Routes under `/projects/{id}/share-links`.
pub fn link_routes() -> Router<AppState> {
    Router::new().route("/", get(list).post(create)).route("/{link_id}", delete(revoke))
}

/// Share links are managed by people: API tokens get 403.
fn no_token(user: Option<&crate::auth::User>) -> Result<(), ApiError> {
    if user.is_some_and(|u| u.via.is_some()) {
        return Err(ApiError::Forbidden("this needs a signed-in session; API tokens cannot do it".into()));
    }
    Ok(())
}

/// Routes under `/share`.
pub fn routes() -> Router<AppState> {
    Router::new().route("/{token}", get(info)).route("/{token}/join", post(join))
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct LinkItem {
    id: Uuid,
    role: Role,
    created_by: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    expires_at: Option<OffsetDateTime>,
    revoked: bool,
}

async fn list(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Vec<LinkItem>>, ApiError> {
    no_token(user.as_ref())?;
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?.require(Role::Editor)?;
    let items = sqlx::query_as(
        "select l.id, l.role, u.name as created_by, l.created_at, l.expires_at, l.revoked_at is not null as revoked \
         from share_links l left join users u on u.id = l.created_by where l.project_id = $1 \
         order by l.created_at desc, l.id desc",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(items))
}

#[derive(Deserialize)]
struct Create {
    role: Role,
    expires_in_days: Option<i64>,
}

async fn create(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    no_token(user.as_ref())?;
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?.require(Role::Editor)?;
    if body.role == Role::Owner {
        return Err(ApiError::BadRequest("a share link cannot give the owner role".into()));
    }
    if body.expires_in_days.is_some_and(|d| !(1..=3650).contains(&d)) {
        return Err(ApiError::BadRequest("expires_in_days must be 1 to 3650".into()));
    }
    let link_id = Uuid::now_v7();
    let raw = auth::new_token();
    sqlx::query(
        "insert into share_links (id, project_id, token_hash, role, created_by, expires_at) \
         values ($1, $2, $3, $4, $5, case when $6::bigint is null then null else now() + make_interval(days => $6::int) end)",
    )
    .bind(link_id)
    .bind(id)
    .bind(token_hash(&raw))
    .bind(body.role)
    .bind(user.as_ref().map(|u| u.id))
    .bind(body.expires_in_days)
    .execute(&state.db)
    .await?;
    let url_path = format!("/s/{raw}");
    Ok((StatusCode::CREATED, Json(json!({ "id": link_id, "role": body.role, "token": raw, "url_path": url_path }))))
}

async fn revoke(
    State(state): State<AppState>,
    P((id, link_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<StatusCode, ApiError> {
    no_token(user.as_ref())?;
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?.require(Role::Editor)?;
    let done = sqlx::query(
        "update share_links set revoked_at = coalesce(revoked_at, now()) where id = $1 and project_id = $2",
    )
    .bind(link_id)
    .bind(id)
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found("share link not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The project and role of a valid link; 404 for unknown, revoked, expired links and deleted projects.
async fn resolve(state: &AppState, token: &str) -> Result<(Uuid, Role), ApiError> {
    let found: Option<(Uuid, Role)> = sqlx::query_as(
        "select l.project_id, l.role from share_links l join projects p on p.id = l.project_id \
         where l.token_hash = $1 and l.revoked_at is null and (l.expires_at is null or l.expires_at > now()) \
         and p.deleted_at is null",
    )
    .bind(token_hash(token))
    .fetch_optional(&state.db)
    .await?;
    found.ok_or_else(|| ApiError::not_found("share link not found"))
}

async fn info(
    State(state): State<AppState>,
    P(token): P<String>,
    MaybeUser(user): MaybeUser,
) -> Result<Json<Value>, ApiError> {
    let (project_id, _) = resolve(&state, &token).await?;
    // A token request is not a person following a link: it gets the same answer as an anonymous visitor.
    let user = user.filter(|u| u.via.is_none());
    let access = project_access(&state.db, project_id, user.as_ref(), Some(&token)).await?;
    Ok(Json(json!({ "project": { "id": access.project.id, "name": access.project.name }, "role": access.role })))
}

async fn join(
    State(state): State<AppState>,
    P(token): P<String>,
    SessionUser(user): SessionUser,
) -> Result<Json<Value>, ApiError> {
    let (project_id, link_role) = resolve(&state, &token).await?;
    let role: Role = sqlx::query_scalar(
        "insert into project_members (project_id, user_id, role) values ($1, $2, $3) \
         on conflict (project_id, user_id) do update set role = greatest(project_members.role, excluded.role) \
         returning role",
    )
    .bind(project_id)
    .bind(user.id)
    .bind(link_role)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({ "project_id": project_id, "role": role })))
}
