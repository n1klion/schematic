//! Authentication building blocks: password hashing, cookie sessions, the `CurrentUser` / `MaybeUser` extractors
//! and the cross-origin guard.

use std::sync::OnceLock;

use argon2::Argon2;
use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use axum::extract::{FromRequestParts, Request};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, Uri, header};
use axum::middleware::Next;
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::AppState;
use crate::error::ApiError;

pub const COOKIE_NAME: &str = "schematic_session";
/// Lifetime of a session, extended while the user keeps using it.
pub const SESSION_DAYS: i64 = 30;

/// The signed-in user as exposed by the API (never includes the password hash).
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

// ---- passwords ----

/// Hashes a password with Argon2id (default parameters) into a PHC string, off the async threads.
pub async fn hash_password(password: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || hash_blocking(&password)).await.map_err(|e| ApiError::Internal(e.into()))?
}

fn hash_blocking(password: &str) -> Result<String, ApiError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("hashing a password: {e}")))
}

/// Checks a password against a stored hash. With `None` (unknown account) it verifies against a dummy hash so
/// that the response time does not reveal whether the email exists.
pub async fn verify_password(password: String, hash: Option<String>) -> Result<bool, ApiError> {
    tokio::task::spawn_blocking(move || {
        static DUMMY: OnceLock<String> = OnceLock::new();
        let known = hash.is_some();
        let hash = match hash {
            Some(h) => h,
            None => match DUMMY.get() {
                Some(h) => h.clone(),
                None => DUMMY.get_or_init(|| hash_blocking("dummy password for timing").unwrap_or_default()).clone(),
            },
        };
        let Ok(parsed) = PasswordHash::new(&hash) else { return Ok(false) };
        let ok = Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok();
        Ok(ok && known)
    })
    .await
    .map_err(|e| ApiError::Internal(e.into()))?
}

// ---- sessions ----

pub fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

/// Starts a session for the user and returns the raw token (it is only ever stored hashed).
pub async fn create_session(db: &PgPool, user_id: Uuid) -> Result<String, ApiError> {
    let token = new_token();
    sqlx::query(
        "insert into sessions (token_hash, user_id, expires_at, last_seen_at) \
         values ($1, $2, now() + make_interval(days => $3), now())",
    )
    .bind(token_hash(&token))
    .bind(user_id)
    .bind(SESSION_DAYS as i32)
    .execute(db)
    .await?;
    Ok(token)
}

pub async fn delete_session(db: &PgPool, token: &str) -> Result<(), ApiError> {
    sqlx::query("delete from sessions where token_hash = $1").bind(token_hash(token)).execute(db).await?;
    Ok(())
}

/// Removes expired sessions; called on login so no background job is needed.
pub async fn delete_expired_sessions(db: &PgPool) -> Result<(), ApiError> {
    sqlx::query("delete from sessions where expires_at < now()").execute(db).await?;
    Ok(())
}

/// The `Set-Cookie` value that carries the token.
pub fn session_cookie(token: &str, secure: bool) -> String {
    cookie(token, SESSION_DAYS * 24 * 3600, secure)
}

/// The `Set-Cookie` value that removes the cookie.
pub fn clear_cookie(secure: bool) -> String {
    cookie("", 0, secure)
}

fn cookie(value: &str, max_age: i64, secure: bool) -> String {
    let secure = if secure { "; Secure" } else { "" };
    format!("{COOKIE_NAME}={value}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}{secure}")
}

/// The session token from the `Cookie` headers, if any.
pub fn session_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, value)| *name == COOKIE_NAME && !value.is_empty())
        .map(|(_, value)| value.to_owned())
}

#[derive(sqlx::FromRow)]
struct SessionUser {
    #[sqlx(flatten)]
    user: User,
    stale: bool,
}

/// Finds the user of a live session and slides its expiry when it has not been touched for an hour.
async fn user_of_session(db: &PgPool, token: &str) -> Result<Option<User>, ApiError> {
    let hash = token_hash(token);
    let found: Option<SessionUser> = sqlx::query_as(
        "select u.id, u.email::text as email, u.name, u.created_at, \
                s.last_seen_at < now() - interval '1 hour' as stale \
         from sessions s join users u on u.id = s.user_id \
         where s.token_hash = $1 and s.expires_at > now()",
    )
    .bind(&hash)
    .fetch_optional(db)
    .await?;
    let Some(found) = found else { return Ok(None) };
    if found.stale {
        sqlx::query(
            "update sessions set last_seen_at = now(), expires_at = now() + make_interval(days => $2) \
             where token_hash = $1",
        )
        .bind(&hash)
        .bind(SESSION_DAYS as i32)
        .execute(db)
        .await?;
    }
    Ok(Some(found.user))
}

// ---- extractors ----

/// The signed-in user; rejects with 401 for anonymous requests.
pub struct CurrentUser(pub User);

/// The signed-in user if there is one, for routes that also allow anonymous access.
pub struct MaybeUser(pub Option<User>);

impl FromRequestParts<AppState> for MaybeUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        match session_token(&parts.headers) {
            Some(token) => Ok(Self(user_of_session(&state.db, &token).await?)),
            None => Ok(Self(None)),
        }
    }
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let MaybeUser(user) = MaybeUser::from_request_parts(parts, state).await?;
        user.map(Self).ok_or(ApiError::Unauthorized)
    }
}

// ---- CSRF ----

/// Cross-site request forgery guard for `/api`.
///
/// The session cookie is `SameSite=Lax`, so browsers do not attach it to cross-site POSTs. As a second layer,
/// every state-changing request (anything but GET/HEAD/OPTIONS) that carries an `Origin` header must have the
/// same authority as the `Host` it was sent to; otherwise it is rejected with 403. Requests without `Origin`
/// (curl, server-side clients) are allowed: they cannot be driven by another site's page. The body of the
/// mutating endpoints is JSON only, which a cross-site HTML form cannot send. Behind a reverse proxy the original
/// host comes in `X-Forwarded-Host` (the Vite dev proxy and most proxies set it), which is accepted as well.
pub async fn same_origin_only(req: Request, next: Next) -> Result<Response, ApiError> {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && req.headers().contains_key(header::ORIGIN)
        && !origin_matches_host(req.headers(), req.uri())
    {
        return Err(ApiError::Forbidden("cross-origin requests are not allowed".into()));
    }
    Ok(next.run(req).await)
}

/// True when the request has an `Origin` header whose authority equals the `Host` the request was sent to (or
/// the first `X-Forwarded-Host`). False for a missing, malformed or foreign `Origin`.
pub fn origin_matches_host(headers: &HeaderMap, uri: &Uri) -> bool {
    let value = |name| headers.get(name).and_then(|h: &HeaderValue| h.to_str().ok());
    let Some(origin_host) = value(header::ORIGIN).and_then(|o| o.split_once("://")).map(|(_, host)| host) else {
        return false;
    };
    let host = value(header::HOST).or_else(|| uri.authority().map(|a| a.as_str()));
    // A proxy may append several hosts; the first one is the client-facing host.
    let forwarded =
        value(HeaderName::from_static("x-forwarded-host")).map(|h| h.split(',').next().unwrap_or("").trim());
    Some(origin_host) == host || Some(origin_host) == forwarded
}

/// Whether the session behind this token still exists and has not expired.
pub async fn session_alive(db: &PgPool, token: &str) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar("select exists (select 1 from sessions where token_hash = $1 and expires_at > now())")
        .bind(token_hash(token))
        .fetch_one(db)
        .await?)
}

/// A fresh random token (32 bytes, base64url) for sessions and share links.
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
