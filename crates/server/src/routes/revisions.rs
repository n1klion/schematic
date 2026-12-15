//! Published revisions: immutable snapshots of the draft files, their history, diffs and restore.

use std::collections::{BTreeMap, HashMap};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use super::files::{diagnostics, rfc3339};
use crate::AppState;
use crate::access::{Role, project_access};
use crate::auth::{MaybeUser, agent_json};
use crate::error::ApiError;
use crate::events::{Changed, Event, emit};
use crate::extract::{J, P, Q, ShareToken};

const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 200;
const MAX_MESSAGE: usize = 500;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(publish))
        .route("/{number}", get(show))
        .route("/{number}/file", get(file))
        .route("/{number}/diff", get(diff))
        .route("/{number}/restore", post(restore))
}

/// SQL hash of a draft column, equal to the SHA-256 stored in `blobs.hash`.
macro_rules! draft_hash {
    ($col:literal) => {
        concat!("sha256(convert_to(", $col, ", 'UTF8'))")
    };
}

/// Latest revision number (if any) and whether the draft differs from it. Compared by hash in SQL, so the file
/// texts never leave the database. Without a revision the draft counts as changed once some file has text.
pub(super) async fn status(db: &mut PgConnection, project_id: Uuid) -> Result<(Option<i32>, bool), ApiError> {
    let latest: Option<(Uuid, i32)> =
        sqlx::query_as("select id, number from revisions where project_id = $1 order by number desc limit 1")
            .bind(project_id)
            .fetch_optional(&mut *db)
            .await?;
    let Some((revision_id, number)) = latest else {
        let any: bool = sqlx::query_scalar("select exists (select 1 from files where project_id = $1 and text <> '')")
            .bind(project_id)
            .fetch_one(&mut *db)
            .await?;
        return Ok((None, any));
    };
    let differs: bool = sqlx::query_scalar(concat!(
        "select exists (select 1 from \
           (select path, ",
        draft_hash!("text"),
        " as th, ",
        draft_hash!("layout"),
        " as lh from files where project_id = $1) f \
         full join (select path, text_hash, layout_hash from revision_files where revision_id = $2) r on r.path = f.path \
         where f.path is null or r.path is null or f.th <> r.text_hash or f.lh <> r.layout_hash)"
    ))
    .bind(project_id)
    .bind(revision_id)
    .fetch_one(&mut *db)
    .await?;
    Ok((Some(number), differs))
}

/// Revisions with author and the path counts against the previous revision (all paths are "added" for the first).
const SELECT_REVISIONS: &str = "select r.id, r.number, r.message, r.created_by, u.name as author_name, \
    r.created_by_token_id as agent_id, k.name as agent_name, r.created_at, \
    pr.number as proposal_number, pr.title as proposal_title, \
    (select count(*) from revision_files c where c.revision_id = r.id \
       and not exists (select 1 from revision_files q where q.revision_id = p.id and q.path = c.path)) as added, \
    (select count(*) from revision_files q where q.revision_id = p.id \
       and not exists (select 1 from revision_files c where c.revision_id = r.id and c.path = q.path)) as removed, \
    (select count(*) from revision_files c join revision_files q on q.path = c.path and q.revision_id = p.id \
       where c.revision_id = r.id and (c.text_hash <> q.text_hash or c.layout_hash <> q.layout_hash)) as changed \
    from revisions r left join users u on u.id = r.created_by \
    left join api_tokens k on k.id = r.created_by_token_id \
    left join proposals pr on pr.id = r.proposal_id \
    left join revisions p on p.project_id = r.project_id and p.number = r.number - 1";

#[derive(sqlx::FromRow)]
struct RevisionRow {
    id: Uuid,
    number: i32,
    message: String,
    created_by: Option<Uuid>,
    author_name: Option<String>,
    agent_id: Option<Uuid>,
    agent_name: Option<String>,
    created_at: OffsetDateTime,
    proposal_number: Option<i32>,
    proposal_title: Option<String>,
    added: i64,
    removed: i64,
    changed: i64,
}

impl RevisionRow {
    fn to_json(&self) -> Value {
        let author = match (self.created_by, &self.author_name) {
            (Some(id), Some(name)) => json!({ "id": id, "name": name }),
            _ => Value::Null,
        };
        let proposal = match (self.proposal_number, &self.proposal_title) {
            (Some(number), Some(title)) => json!({ "number": number, "title": title }),
            _ => Value::Null,
        };
        json!({ "number": self.number, "message": self.message, "created_by": author, "proposal": proposal,
            "agent": agent_json(self.agent_id, self.agent_name.clone()), "created_at": rfc3339(self.created_at),
            "summary": { "added": self.added, "removed": self.removed, "changed": self.changed } })
    }
}

async fn revision_row(db: &PgPool, project_id: Uuid, number: i32) -> Result<RevisionRow, ApiError> {
    sqlx::query_as(&format!("{SELECT_REVISIONS} where r.project_id = $1 and r.number = $2"))
        .bind(project_id)
        .bind(number)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("revision not found"))
}

#[derive(Deserialize)]
struct Publish {
    message: String,
}

/// The trimmed revision message, 1 to 500 characters.
pub(super) fn validate_message(message: &str) -> Result<&str, ApiError> {
    let message = message.trim();
    if !(1..=MAX_MESSAGE).contains(&message.chars().count()) {
        return Err(ApiError::BadRequest(format!("message must be 1 to {MAX_MESSAGE} characters")));
    }
    Ok(message)
}

/// Snapshots the draft of the project into the next revision inside the caller's transaction (409 `nothing to
/// publish` when the draft equals the latest revision). Locks the project row, which serializes publishes and
/// restores of one project: the number is max + 1 under this lock. Returns the revision id and number.
pub(super) async fn publish_draft(
    tx: &mut PgConnection,
    project_id: Uuid,
    message: &str,
    by: Option<Uuid>,
    by_token: Option<Uuid>,
    proposal_id: Option<Uuid>,
) -> Result<(Uuid, i32), ApiError> {
    sqlx::query("select id from projects where id = $1 for update").bind(project_id).fetch_one(&mut *tx).await?;
    let (latest, changed) = status(&mut *tx, project_id).await?;
    if !changed {
        return Err(ApiError::Conflict("nothing to publish".into()));
    }
    sqlx::query(concat!(
        "insert into blobs (hash, content) \
         select ",
        draft_hash!("c"),
        ", c from (select text as c from files where project_id = $1 union select layout from files where project_id = $1) s \
         order by 1 on conflict do nothing"
    ))
    .bind(project_id)
    .execute(&mut *tx)
    .await?;
    let revision_id = Uuid::now_v7();
    let number = latest.unwrap_or(0) + 1;
    sqlx::query(
        "insert into revisions (id, project_id, number, message, created_by, created_by_token_id, proposal_id) \
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(revision_id)
    .bind(project_id)
    .bind(number)
    .bind(message)
    .bind(by)
    .bind(by_token)
    .bind(proposal_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(concat!(
        "insert into revision_files (revision_id, path, text_hash, layout_hash) \
         select $2, path, ",
        draft_hash!("text"),
        ", ",
        draft_hash!("layout"),
        " from files where project_id = $1"
    ))
    .bind(project_id)
    .bind(revision_id)
    .execute(&mut *tx)
    .await?;
    Ok((revision_id, number))
}

async fn publish(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Publish>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    let message = validate_message(&body.message)?;
    let author_id = user.as_ref().map(|u| u.id);
    let token_id = user.as_ref().and_then(|u| u.token_id());

    let mut tx = state.db.begin().await?;
    let (revision_id, number) = publish_draft(&mut tx, id, message, author_id, token_id, None).await?;
    tx.commit().await?;
    emit(&state, Event::RevisionPublished { project_id: id, revision_id, number, author_id, token_id });
    let row = revision_row(&state.db, id, number).await?;
    Ok((StatusCode::CREATED, Json(row.to_json())))
}

#[derive(Deserialize)]
struct ListQuery {
    before: Option<i32>,
    limit: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<ListQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(ApiError::BadRequest(format!("limit must be 1 to {MAX_LIMIT}")));
    }
    let rows: Vec<RevisionRow> = sqlx::query_as(&format!(
        "{SELECT_REVISIONS} where r.project_id = $1 and ($2::int is null or r.number < $2) \
         order by r.number desc limit $3"
    ))
    .bind(id)
    .bind(query.before)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.iter().map(RevisionRow::to_json).collect()))
}

/// The id of a revision of the project, or 404.
async fn revision_id(db: &PgPool, project_id: Uuid, number: i32) -> Result<Uuid, ApiError> {
    sqlx::query_scalar("select id from revisions where project_id = $1 and number = $2")
        .bind(project_id)
        .bind(number)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("revision not found"))
}

async fn show(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let row = revision_row(&state.db, id, number).await?;
    let files: Vec<(String, i32)> = sqlx::query_as(
        "select f.path, octet_length(b.content) from revision_files f join blobs b on b.hash = f.text_hash \
         where f.revision_id = $1 order by f.path",
    )
    .bind(row.id)
    .fetch_all(&state.db)
    .await?;
    let mut value = row.to_json();
    value["files"] = files.into_iter().map(|(path, size)| json!({ "path": path, "size": size })).collect();
    Ok(Json(value))
}

#[derive(Deserialize)]
struct FileQuery {
    path: String,
}

async fn file(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<FileQuery>,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let revision = revision_id(&state.db, id, number).await?;
    let (text, layout): (String, String) = sqlx::query_as(
        "select t.content, l.content from revision_files f join blobs t on t.hash = f.text_hash \
         join blobs l on l.hash = f.layout_hash where f.revision_id = $1 and f.path = $2",
    )
    .bind(revision)
    .bind(&query.path)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::not_found("file not found in this revision"))?;
    let diagnostics = diagnostics(text.clone()).await?;
    Ok(Json(json!({ "path": query.path, "text": text, "layout": layout, "diagnostics": diagnostics })))
}

/// One side of a diff.
#[derive(Clone, Copy)]
pub(super) enum Source {
    Empty,
    Draft,
    Revision(Uuid),
    /// The files a proposal puts in place (its deleted paths are absent).
    Proposal(Uuid),
}

type Hashes = (Vec<u8>, Vec<u8>);

/// `path -> (text hash, layout hash)` of one side, limited to `only` when given.
async fn entries(
    db: &PgPool,
    project_id: Uuid,
    source: Source,
    only: Option<&[String]>,
) -> Result<BTreeMap<String, Hashes>, ApiError> {
    let rows: Vec<(String, Vec<u8>, Vec<u8>)> = match source {
        Source::Empty => Vec::new(),
        Source::Draft => {
            sqlx::query_as(concat!(
                "select path, ",
                draft_hash!("text"),
                ", ",
                draft_hash!("layout"),
                " from files where project_id = $1 and ($2::text[] is null or path = any($2))"
            ))
            .bind(project_id)
            .bind(only)
            .fetch_all(db)
            .await?
        }
        Source::Revision(revision) => {
            sqlx::query_as(
                "select path, text_hash, layout_hash from revision_files \
                 where revision_id = $1 and ($2::text[] is null or path = any($2))",
            )
            .bind(revision)
            .bind(only)
            .fetch_all(db)
            .await?
        }
        Source::Proposal(proposal) => {
            sqlx::query_as(
                "select path, text_hash, layout_hash from proposal_files \
                 where proposal_id = $1 and not deleted and ($2::text[] is null or path = any($2))",
            )
            .bind(proposal)
            .bind(only)
            .fetch_all(db)
            .await?
        }
    };
    Ok(rows.into_iter().map(|(p, t, l)| (p, (t, l))).collect())
}

async fn texts(
    db: &PgPool,
    project_id: Uuid,
    source: Source,
    paths: &[String],
) -> Result<HashMap<String, String>, ApiError> {
    let rows: Vec<(String, String)> = match source {
        Source::Empty => Vec::new(),
        Source::Draft => {
            sqlx::query_as("select path, text from files where project_id = $1 and path = any($2)")
                .bind(project_id)
                .bind(paths)
                .fetch_all(db)
                .await?
        }
        Source::Revision(revision) => {
            sqlx::query_as(
                "select f.path, b.content from revision_files f join blobs b on b.hash = f.text_hash \
                 where f.revision_id = $1 and f.path = any($2)",
            )
            .bind(revision)
            .bind(paths)
            .fetch_all(db)
            .await?
        }
        Source::Proposal(proposal) => {
            sqlx::query_as(
                "select f.path, b.content from proposal_files f join blobs b on b.hash = f.text_hash \
                 where f.proposal_id = $1 and not f.deleted and f.path = any($2)",
            )
            .bind(proposal)
            .bind(paths)
            .fetch_all(db)
            .await?
        }
    };
    Ok(rows.into_iter().collect())
}

#[derive(Deserialize)]
struct DiffQuery {
    against: Option<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum Status {
    Added,
    Removed,
    Changed,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Removed => "removed",
            Self::Changed => "changed",
        }
    }
}

/// The `{files: [...]}` document of the changes that take `base` to `target` (per path: status, whether the layout
/// changed, semantic changes), optionally limited to the paths `only`. Unchanged paths are omitted.
pub(super) async fn compute_diff(
    db: &PgPool,
    project_id: Uuid,
    base: Source,
    target: Source,
    only: Option<&[String]>,
) -> Result<Value, ApiError> {
    let old = entries(db, project_id, base, only).await?;
    let new = entries(db, project_id, target, only).await?;
    let empty_layout = Sha256::digest(b"").to_vec();
    let mut items: Vec<(String, Status, bool)> = Vec::new(); // path, status, layout changed
    for (path, (nt, nl)) in &new {
        match old.get(path) {
            None => items.push((path.clone(), Status::Added, *nl != empty_layout)),
            Some((ot, ol)) if ot != nt || ol != nl => items.push((path.clone(), Status::Changed, ol != nl)),
            Some(_) => {}
        }
    }
    for (path, (_, ol)) in &old {
        if !new.contains_key(path) {
            items.push((path.clone(), Status::Removed, *ol != empty_layout));
        }
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));

    let old_paths: Vec<String> = items.iter().filter(|i| i.1 != Status::Added).map(|i| i.0.clone()).collect();
    let new_paths: Vec<String> = items.iter().filter(|i| i.1 != Status::Removed).map(|i| i.0.clone()).collect();
    let mut old_texts = texts(db, project_id, base, &old_paths).await?;
    let mut new_texts = texts(db, project_id, target, &new_paths).await?;
    let jobs: Vec<(String, Status, bool, String, String)> = items
        .into_iter()
        .map(|(path, status, layout_changed)| {
            let o = old_texts.remove(&path).unwrap_or_default();
            let n = new_texts.remove(&path).unwrap_or_default();
            (path, status, layout_changed, o, n)
        })
        .collect();

    let files = tokio::task::spawn_blocking(move || {
        jobs.into_iter()
            .map(|(path, status, layout_changed, o, n)| {
                let changes: Vec<Value> = if o == n {
                    Vec::new()
                } else {
                    let d = schematic_core::diff::diff(&schematic_core::parse(&o), &schematic_core::parse(&n));
                    d.changes
                        .iter()
                        .filter_map(|c| {
                            let mut v = serde_json::to_value(c).ok()?;
                            v["display"] = json!(c.to_string());
                            Some(v)
                        })
                        .collect()
                };
                json!({ "path": path, "status": status.name(), "layout_changed": layout_changed, "changes": changes })
            })
            .collect::<Vec<Value>>()
    })
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    Ok(json!({ "files": files }))
}

/// Changes that take the schema from `against` (default: the previous revision, empty for the first) to this
/// revision, per path. `against=draft` therefore lists what restoring this revision would change in the draft.
async fn diff(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<DiffQuery>,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let target = Source::Revision(revision_id(&state.db, id, number).await?);
    let base = match query.against.as_deref() {
        None | Some("previous") => {
            let previous: Option<Uuid> =
                sqlx::query_scalar("select id from revisions where project_id = $1 and number = $2")
                    .bind(id)
                    .bind(number - 1)
                    .fetch_optional(&state.db)
                    .await?;
            previous.map_or(Source::Empty, Source::Revision)
        }
        Some("draft") => Source::Draft,
        Some(n) => {
            let n: i32 = n.parse().map_err(|_| ApiError::BadRequest("against: a number, draft or previous".into()))?;
            Source::Revision(revision_id(&state.db, id, n).await?)
        }
    };
    Ok(Json(compute_diff(&state.db, id, base, target, None).await?))
}

async fn restore(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    let revision = revision_id(&state.db, id, number).await?;
    let by = user.as_ref().map(|u| u.id);
    let by_token = user.as_ref().and_then(|u| u.token_id());

    let mut tx = state.db.begin().await?;
    sqlx::query("select id from projects where id = $1 for update").bind(id).fetch_one(&mut *tx).await?;
    // Existing paths: only files whose text or layout differ are touched (and get a new version).
    sqlx::query(
        "update files f set text = t.content, layout = l.content, version = f.version + 1, updated_at = now(), \
                updated_by = $3, updated_by_token_id = $4 \
         from revision_files r join blobs t on t.hash = r.text_hash join blobs l on l.hash = r.layout_hash \
         where r.revision_id = $2 and f.project_id = $1 and f.path = r.path \
           and (f.text <> t.content or f.layout <> l.content)",
    )
    .bind(id)
    .bind(revision)
    .bind(by)
    .bind(by_token)
    .execute(&mut *tx)
    .await?;
    let missing: Vec<String> = sqlx::query_scalar(
        "select r.path from revision_files r where r.revision_id = $2 \
         and not exists (select 1 from files f where f.project_id = $1 and f.path = r.path)",
    )
    .bind(id)
    .bind(revision)
    .fetch_all(&mut *tx)
    .await?;
    for path in missing {
        sqlx::query(
            "insert into files (id, project_id, path, text, layout, updated_by, updated_by_token_id) \
             select $1, $2, r.path, t.content, l.content, $5, $6 from revision_files r \
             join blobs t on t.hash = r.text_hash join blobs l on l.hash = r.layout_hash \
             where r.revision_id = $3 and r.path = $4",
        )
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(revision)
        .bind(path)
        .bind(by)
        .bind(by_token)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "delete from files where project_id = $1 \
         and path not in (select path from revision_files where revision_id = $2)",
    )
    .bind(id)
    .bind(revision)
    .execute(&mut *tx)
    .await?;
    sqlx::query("update projects set updated_at = now() where id = $1").bind(id).execute(&mut *tx).await?;
    type FileRow = (Uuid, String, i64, OffsetDateTime, Option<String>, Option<Uuid>, Option<String>);
    let files: Vec<FileRow> = sqlx::query_as(
        "select f.id, f.path, f.version, f.updated_at, u.name, f.updated_by_token_id, k.name \
         from files f left join users u on u.id = f.updated_by \
         left join api_tokens k on k.id = f.updated_by_token_id where f.project_id = $1 order by f.path",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Revision });
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    Ok(Json(
        files
            .into_iter()
            .map(|(id, path, version, updated_at, updated_by, agent_id, agent_name)| {
                json!({ "id": id, "path": path, "version": version, "updated_at": rfc3339(updated_at),
                    "updated_by": updated_by, "agent": agent_json(agent_id, agent_name) })
            })
            .collect(),
    ))
}
