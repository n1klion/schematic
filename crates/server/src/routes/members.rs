use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::AppState;
use crate::access::{Role, project_access};
use crate::auth::{MaybeUser, SessionUser};
use crate::error::ApiError;
use crate::extract::{J, P, ShareToken};

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(list).post(add)).route("/{user_id}", patch(change).delete(remove))
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    name: String,
    email: String,
    role: Role,
}

impl Row {
    fn json(&self) -> Value {
        json!({ "user": { "id": self.id, "name": self.name, "email": self.email }, "role": self.role })
    }
}

const SELECT: &str = "select u.id, u.name, u.email::text as email, m.role \
                      from project_members m join users u on u.id = m.user_id where m.project_id = $1";

async fn list(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Vec<Value>>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let rows: Vec<Row> = sqlx::query_as(&format!("{SELECT} order by m.role desc, m.created_at, u.id"))
        .bind(id)
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows.iter().map(Row::json).collect()))
}

#[derive(Deserialize)]
struct Add {
    email: String,
    role: Role,
}

async fn add(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    SessionUser(user): SessionUser,
    ShareToken(token): ShareToken,
    J(body): J<Add>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    project_access(&state.db, id, Some(&user), token.as_deref()).await?.require(Role::Owner)?;
    let target: Option<Uuid> = sqlx::query_scalar("select id from users where email = $1::citext")
        .bind(body.email.trim())
        .fetch_optional(&state.db)
        .await?;
    let target = target.ok_or_else(|| ApiError::not_found("no user with this email"))?;
    let inserted = sqlx::query(
        "insert into project_members (project_id, user_id, role) values ($1, $2, $3) on conflict do nothing",
    )
    .bind(id)
    .bind(target)
    .bind(body.role)
    .execute(&state.db)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(ApiError::Conflict("the user is already a member".into()));
    }
    sqlx::query("update projects set updated_at = now() where id = $1").bind(id).execute(&state.db).await?;
    let row: Row =
        sqlx::query_as(&format!("{SELECT} and u.id = $2")).bind(id).bind(target).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(row.json())))
}

/// Locks the project's members so that two concurrent changes cannot both remove the last owner.
async fn lock_members(tx: &mut PgConnection, project_id: Uuid) -> Result<(), ApiError> {
    sqlx::query("select id from projects where id = $1 for update").bind(project_id).execute(tx).await?;
    Ok(())
}

async fn other_owners(tx: &mut PgConnection, project_id: Uuid, user_id: Uuid) -> Result<i64, ApiError> {
    Ok(sqlx::query_scalar(
        "select count(*) from project_members where project_id = $1 and role = 'owner' and user_id <> $2",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_one(tx)
    .await?)
}

#[derive(Deserialize)]
struct Change {
    role: Role,
}

async fn change(
    State(state): State<AppState>,
    P((id, user_id)): P<(Uuid, Uuid)>,
    SessionUser(user): SessionUser,
    ShareToken(token): ShareToken,
    J(body): J<Change>,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, Some(&user), token.as_deref()).await?.require(Role::Owner)?;
    let mut tx = state.db.begin().await?;
    lock_members(&mut tx, id).await?;
    if body.role != Role::Owner && other_owners(&mut tx, id, user_id).await? == 0 {
        let is_owner: Option<Role> =
            sqlx::query_scalar("select role from project_members where project_id = $1 and user_id = $2")
                .bind(id)
                .bind(user_id)
                .fetch_optional(&mut *tx)
                .await?;
        if is_owner == Some(Role::Owner) {
            return Err(ApiError::Conflict("a project must keep at least one owner".into()));
        }
    }
    let done = sqlx::query("update project_members set role = $3 where project_id = $1 and user_id = $2")
        .bind(id)
        .bind(user_id)
        .bind(body.role)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found("member not found"));
    }
    tx.commit().await?;
    member_json(&state.db, id, user_id).await
}

async fn member_json(db: &PgPool, project_id: Uuid, user_id: Uuid) -> Result<Json<Value>, ApiError> {
    let row: Row =
        sqlx::query_as(&format!("{SELECT} and u.id = $2")).bind(project_id).bind(user_id).fetch_one(db).await?;
    Ok(Json(row.json()))
}

async fn remove(
    State(state): State<AppState>,
    P((id, user_id)): P<(Uuid, Uuid)>,
    SessionUser(user): SessionUser,
    ShareToken(token): ShareToken,
) -> Result<StatusCode, ApiError> {
    let access = project_access(&state.db, id, Some(&user), token.as_deref()).await?;
    if user_id != user.id {
        access.require(Role::Owner)?;
    }
    let mut tx = state.db.begin().await?;
    lock_members(&mut tx, id).await?;
    let role: Option<Role> =
        sqlx::query_scalar("select role from project_members where project_id = $1 and user_id = $2")
            .bind(id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    let role = role.ok_or_else(|| ApiError::not_found("member not found"))?;
    if role == Role::Owner && other_owners(&mut tx, id, user_id).await? == 0 {
        return Err(ApiError::Conflict("a project must keep at least one owner".into()));
    }
    sqlx::query("delete from project_members where project_id = $1 and user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
