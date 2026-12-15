use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{AppendHeaders, IntoResponse};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::AppState;
use crate::auth::{self, CurrentUser, User};
use crate::error::ApiError;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/signup", post(signup))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me))
}

const PASSWORD_LEN: std::ops::RangeInclusive<usize> = 8..=256;

#[derive(Deserialize)]
struct Signup {
    email: String,
    name: String,
    password: String,
}

#[derive(Deserialize)]
struct Login {
    email: String,
    password: String,
}

fn body<T>(json: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    json.map(|Json(v)| v).map_err(|e| ApiError::BadRequest(e.body_text()))
}

fn validate_email(email: &str) -> Result<(), ApiError> {
    let ok = email.len() <= 254
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && !domain.contains('@')
                && domain.find('.').is_some_and(|i| i > 0 && i + 1 < domain.len())
        });
    if ok { Ok(()) } else { Err(ApiError::BadRequest("email must look like name@example.com".into())) }
}

fn user_response(user: &User) -> Json<Value> {
    Json(json!({ "user": user }))
}

fn set_cookie(value: &str) -> Result<AppendHeaders<[(header::HeaderName, HeaderValue); 1]>, ApiError> {
    let value = HeaderValue::from_str(value).map_err(|e| ApiError::Internal(e.into()))?;
    Ok(AppendHeaders([(header::SET_COOKIE, value)]))
}

async fn signup(
    State(state): State<AppState>,
    json: Result<Json<Signup>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    if !state.config.allow_signup {
        return Err(ApiError::Forbidden("sign-up is disabled".into()));
    }
    let Signup { email, name, password } = body(json)?;
    let (email, name) = (email.trim().to_owned(), name.trim().to_owned());
    validate_email(&email)?;
    if !(1..=100).contains(&name.chars().count()) {
        return Err(ApiError::BadRequest("name must be 1 to 100 characters".into()));
    }
    if !PASSWORD_LEN.contains(&password.chars().count()) {
        return Err(ApiError::BadRequest("password must be 8 to 256 characters".into()));
    }
    let hash = auth::hash_password(password).await?;
    let inserted: Result<User, sqlx::Error> = sqlx::query_as(
        "insert into users (id, email, name, password_hash) values ($1, $2, $3, $4) \
         returning id, email::text as email, name, created_at",
    )
    .bind(Uuid::now_v7())
    .bind(&email)
    .bind(&name)
    .bind(&hash)
    .fetch_one(&state.db)
    .await;
    let user = match inserted {
        Ok(user) => user,
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::Conflict("an account with this email already exists".into()));
        }
        Err(e) => return Err(e.into()),
    };
    let token = auth::create_session(&state.db, user.id).await?;
    let cookie = set_cookie(&auth::session_cookie(&token, state.config.cookie_secure))?;
    Ok((StatusCode::CREATED, cookie, user_response(&user)))
}

async fn login(
    State(state): State<AppState>,
    json: Result<Json<Login>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let Login { email, password } = body(json)?;
    let row: Option<(Uuid, String, String, time::OffsetDateTime, Option<String>)> =
        sqlx::query_as("select id, email::text, name, created_at, password_hash from users where email = $1::citext")
            .bind(email.trim())
            .fetch_optional(&state.db)
            .await?;
    let (user, hash) = match row {
        Some((id, email, name, created_at, hash)) => (Some(User { id, email, name, created_at, via: None }), hash),
        None => (None, None),
    };
    // Accounts without a password (OAuth only) and unknown emails get the same answer after the same work.
    let ok = auth::verify_password(password, hash).await?;
    let Some(user) = user.filter(|_| ok) else {
        return Err(ApiError::InvalidCredentials);
    };
    auth::delete_expired_sessions(&state.db).await?;
    let token = auth::create_session(&state.db, user.id).await?;
    let cookie = set_cookie(&auth::session_cookie(&token, state.config.cookie_secure))?;
    Ok((cookie, user_response(&user)))
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<impl IntoResponse, ApiError> {
    if let Some(token) = auth::session_token(&headers) {
        auth::delete_session(&state.db, &token).await?;
    }
    let cookie = set_cookie(&auth::clear_cookie(state.config.cookie_secure))?;
    Ok((StatusCode::NO_CONTENT, cookie))
}

async fn me(CurrentUser(user): CurrentUser) -> Json<Value> {
    // `token` is set when the request was authenticated with an API token.
    let token = user.via.as_ref().map(|t| {
        json!({ "id": t.id, "name": t.name, "scopes": t.scopes,
        "project_ids": t.project_ids })
    });
    Json(json!({ "user": user, "token": token }))
}
