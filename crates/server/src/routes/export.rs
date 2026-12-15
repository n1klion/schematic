//! Export of a schema file as SQL DDL or Mongoose schemas, from the draft or from a published revision.

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderName, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use schematic_core::Severity;
use schematic_core::export::{self, Format};
use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::AppState;
use crate::access::project_access;
use crate::auth::MaybeUser;
use crate::error::ApiError;
use crate::extract::{P, Q, ShareToken};

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(export))
}

#[derive(Deserialize)]
struct ExportQuery {
    format: Option<String>,
    path: Option<String>,
    revision: Option<i32>,
    db: Option<String>,
}

/// The path of the file to export: the given one, or the only file of the project.
fn pick(path: Option<&String>, found: Vec<String>) -> Result<String, ApiError> {
    match (path, found.as_slice()) {
        (Some(p), _) if found.contains(p) => Ok(p.clone()),
        (Some(_), _) => Err(ApiError::not_found("file not found")),
        (None, [only]) => Ok(only.clone()),
        (None, []) => Err(ApiError::not_found("the project has no files")),
        (None, many) => Err(ApiError::BadRequest(format!("path is required: the project has {} files", many.len()))),
    }
}

async fn draft_file(db: &PgPool, project_id: Uuid, path: Option<&String>) -> Result<(String, String), ApiError> {
    let paths: Vec<String> = match path {
        Some(p) => {
            sqlx::query_scalar("select path from files where project_id = $1 and path = $2")
                .bind(project_id)
                .bind(p)
                .fetch_all(db)
                .await?
        }
        None => {
            sqlx::query_scalar("select path from files where project_id = $1 order by path limit 2")
                .bind(project_id)
                .fetch_all(db)
                .await?
        }
    };
    let path = pick(path, paths)?;
    let text = sqlx::query_scalar("select text from files where project_id = $1 and path = $2")
        .bind(project_id)
        .bind(&path)
        .fetch_one(db)
        .await?;
    Ok((path, text))
}

async fn revision_file(
    db: &PgPool,
    project_id: Uuid,
    number: i32,
    path: Option<&String>,
) -> Result<(String, String), ApiError> {
    let revision: Uuid = sqlx::query_scalar("select id from revisions where project_id = $1 and number = $2")
        .bind(project_id)
        .bind(number)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("revision not found"))?;
    let paths: Vec<String> = match path {
        Some(p) => {
            sqlx::query_scalar("select path from revision_files where revision_id = $1 and path = $2")
                .bind(revision)
                .bind(p)
                .fetch_all(db)
                .await?
        }
        None => {
            sqlx::query_scalar("select path from revision_files where revision_id = $1 order by path limit 2")
                .bind(revision)
                .fetch_all(db)
                .await?
        }
    };
    let path = pick(path, paths)?;
    let text = sqlx::query_scalar(
        "select b.content from revision_files f join blobs b on b.hash = f.text_hash \
         where f.revision_id = $1 and f.path = $2",
    )
    .bind(revision)
    .bind(&path)
    .fetch_one(db)
    .await?;
    Ok((path, text))
}

/// `schema.schm` and `sql` become `schema.sql`; anything outside `[A-Za-z0-9._-]` becomes `_`.
fn filename(path: &str, extension: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let stem = name.strip_suffix(".schm").unwrap_or(name);
    let stem: String =
        stem.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    format!("{}.{extension}", if stem.is_empty() { "schema" } else { &stem })
}

async fn export(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<ExportQuery>,
) -> Result<Response, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let format = match query.format.as_deref() {
        Some(name) => {
            Format::from_name(name).ok_or_else(|| ApiError::BadRequest("format must be sql or mongoose".into()))?
        }
        None => return Err(ApiError::BadRequest("format is required: sql or mongoose".into())),
    };
    let (path, text) = match query.revision {
        Some(number) => revision_file(&state.db, id, number, query.path.as_ref()).await?,
        None => draft_file(&state.db, id, query.path.as_ref()).await?,
    };
    let db = query.db;
    let (output, errors, warnings) = tokio::task::spawn_blocking(move || {
        let schema = schematic_core::parse(&text);
        let count = |s: Severity| schema.diagnostics.iter().filter(|d| d.severity == s).count();
        let (errors, warnings) = (count(Severity::Error), count(Severity::Warning));
        export::export(&schema, format, db.as_deref()).map(|out| (out, errors, warnings))
    })
    .await
    .map_err(|e| ApiError::Internal(e.into()))?
    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    let disposition = format!("attachment; filename=\"{}\"", filename(&path, format.extension()));
    let header = |name: &'static str, value: String| {
        (HeaderName::from_static(name), HeaderValue::from_str(&value).expect("ASCII header value"))
    };
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8")),
            (header::CONTENT_DISPOSITION, HeaderValue::from_str(&disposition).expect("ASCII header value")),
            header("x-schematic-errors", errors.to_string()),
            header("x-schematic-warnings", warnings.to_string()),
        ],
        output,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filenames_are_safe() {
        assert_eq!(filename("schema.schm", "sql"), "schema.sql");
        assert_eq!(filename("db/shop mongo.schm", "models.ts"), "shop_mongo.models.ts");
        assert_eq!(filename("\"x\".schm", "sql"), "_x_.sql");
        assert_eq!(filename(".schm", "sql"), "schema.sql");
    }
}
