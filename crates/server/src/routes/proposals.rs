//! Proposals: a change set against a published revision that an editor reviews, edits and then applies or rejects.
//!
//! A proposal stores only the paths it changes (`proposal_files`, contents are shared blobs). Applying it puts
//! those files into the draft and optionally publishes a revision; the files it does not list stay as they are in
//! the draft. A proposal conflicts with the draft when the draft's version of one of its paths differs from the
//! version in the proposal's base revision, i.e. somebody changed that file after the proposal was written.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgExecutor, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use super::comments;
use super::files::{MAX_BODY, diagnostics, rfc3339, validate_layout, validate_path, validate_text};
use super::revisions::{Source, compute_diff, publish_draft, validate_message};
use crate::AppState;
use crate::access::{Access, Role, project_access};
use crate::auth::{MaybeUser, User, agent_json};
use crate::error::ApiError;
use crate::events::{Changed, Event, emit};
use crate::extract::{J, P, Q, ShareToken};

const MAX_TITLE: usize = 200;
const MAX_DESCRIPTION: usize = 20_000;
const MAX_REASON: usize = 1_000;
const MAX_FILES: usize = 500;
const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 200;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create).layer(DefaultBodyLimit::max(MAX_BODY)))
        .route("/{number}", get(show).put(update).layer(DefaultBodyLimit::max(MAX_BODY)))
        .route("/{number}/file", get(file))
        .route("/{number}/diff", get(diff))
        .route("/{number}/apply", post(apply))
        .route("/{number}/reject", post(reject))
        .route("/{number}/withdraw", post(withdraw))
}

// ---- rows ----

/// A proposal with the names of the people and agents behind it.
const SELECT: &str = "select p.id, p.number, p.title, p.description, p.status, p.base_revision, p.created_by, \
    u.name as author_name, p.created_by_token_id as agent_id, k.name as agent_name, p.created_at, p.updated_at, \
    p.closed_at, p.closed_by, cu.name as closed_by_name, p.closed_by_token_id as closed_agent_id, \
    ck.name as closed_agent_name, p.close_reason, p.applied_revision \
    from proposals p left join users u on u.id = p.created_by left join api_tokens k on k.id = p.created_by_token_id \
    left join users cu on cu.id = p.closed_by left join api_tokens ck on ck.id = p.closed_by_token_id";

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    number: i32,
    title: String,
    description: String,
    status: String,
    base_revision: Option<i32>,
    created_by: Option<Uuid>,
    author_name: Option<String>,
    agent_id: Option<Uuid>,
    agent_name: Option<String>,
    created_at: OffsetDateTime,
    updated_at: OffsetDateTime,
    closed_at: Option<OffsetDateTime>,
    closed_by: Option<Uuid>,
    closed_by_name: Option<String>,
    closed_agent_id: Option<Uuid>,
    closed_agent_name: Option<String>,
    close_reason: Option<String>,
    applied_revision: Option<i32>,
}

fn user_ref(id: Option<Uuid>, name: Option<String>) -> Value {
    match (id, name) {
        (Some(id), Some(name)) => json!({ "id": id, "name": name }),
        _ => Value::Null,
    }
}

impl Row {
    fn is_open(&self) -> bool {
        self.status == "open"
    }

    /// The fields shared by the list and the detail.
    fn to_json(&self) -> Value {
        json!({ "number": self.number, "title": self.title, "status": self.status, "base_revision": self.base_revision,
            "author": user_ref(self.created_by, self.author_name.clone()),
            "agent": agent_json(self.agent_id, self.agent_name.clone()),
            "created_at": rfc3339(self.created_at), "updated_at": rfc3339(self.updated_at),
            "applied_revision": self.applied_revision })
    }

    fn closed_json(&self) -> Value {
        match self.closed_at {
            Some(at) => json!({ "at": rfc3339(at), "by": user_ref(self.closed_by, self.closed_by_name.clone()),
                "agent": agent_json(self.closed_agent_id, self.closed_agent_name.clone()),
                "reason": self.close_reason }),
            None => Value::Null,
        }
    }
}

/// The proposal `number` of the project, or 404. With `lock` the row stays locked until the transaction ends.
async fn load<'e>(db: impl PgExecutor<'e>, project_id: Uuid, number: i32, lock: bool) -> Result<Row, ApiError> {
    let sql =
        format!("{SELECT} where p.project_id = $1 and p.number = $2{}", if lock { " for update of p" } else { "" });
    sqlx::query_as(&sql)
        .bind(project_id)
        .bind(number)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("proposal not found"))
}

/// The id of the revision with this number (the base of a proposal), `None` for no base.
async fn revision_of(db: &mut PgConnection, project_id: Uuid, number: Option<i32>) -> Result<Option<Uuid>, ApiError> {
    let Some(number) = number else { return Ok(None) };
    let id: Option<Uuid> = sqlx::query_scalar("select id from revisions where project_id = $1 and number = $2")
        .bind(project_id)
        .bind(number)
        .fetch_optional(&mut *db)
        .await?;
    id.map(Some).ok_or_else(|| ApiError::BadRequest(format!("revision {number} does not exist")))
}

fn actor(user: &Option<User>) -> Result<&User, ApiError> {
    user.as_ref().ok_or(ApiError::Unauthorized)
}

fn is_author(row: &Row, user: &Option<User>) -> bool {
    user.as_ref().is_some_and(|u| row.created_by == Some(u.id))
}

fn require_open(row: &Row) -> Result<(), ApiError> {
    if row.is_open() { Ok(()) } else { Err(ApiError::Conflict(format!("the proposal is already {}", row.status))) }
}

/// Edit rights: the author (still at least a commenter) or an editor.
fn require_edit(row: &Row, access: &Access, user: &Option<User>) -> Result<(), ApiError> {
    access.require(Role::Commenter)?;
    if access.role >= Role::Editor || is_author(row, user) {
        Ok(())
    } else {
        Err(ApiError::Forbidden("only the author or an editor can change this proposal".into()))
    }
}

// ---- conflicts ----

struct Conflict {
    proposal_id: Uuid,
    path: String,
    reason: &'static str,
}

#[derive(sqlx::FromRow)]
struct ConflictRow {
    proposal_id: Uuid,
    path: String,
    base_text: Option<Vec<u8>>,
    base_layout: Option<Vec<u8>>,
    draft_text: Option<Vec<u8>>,
    draft_layout: Option<Vec<u8>>,
    latest_text: Option<Vec<u8>>,
    latest_layout: Option<Vec<u8>>,
}

/// The paths of the given proposals whose current draft (`draft_changed`) or latest published revision
/// (`published_changed`, only reported when the draft still equals the base) differ from the proposal's base.
/// Compared by hash in SQL: the texts never leave the database.
async fn conflicts<'e>(
    db: impl PgExecutor<'e>,
    project_id: Uuid,
    proposal_ids: &[Uuid],
) -> Result<Vec<Conflict>, ApiError> {
    if proposal_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows: Vec<ConflictRow> = sqlx::query_as(
        "select pf.proposal_id, pf.path, bf.text_hash as base_text, bf.layout_hash as base_layout, \
                sha256(convert_to(f.text, 'UTF8')) as draft_text, sha256(convert_to(f.layout, 'UTF8')) as draft_layout, \
                lf.text_hash as latest_text, lf.layout_hash as latest_layout \
         from proposal_files pf join proposals p on p.id = pf.proposal_id \
         left join revisions br on br.project_id = p.project_id and br.number = p.base_revision \
         left join revision_files bf on bf.revision_id = br.id and bf.path = pf.path \
         left join files f on f.project_id = p.project_id and f.path = pf.path \
         left join revision_files lf on lf.path = pf.path and lf.revision_id = \
              (select id from revisions where project_id = $2 order by number desc limit 1) \
         where pf.proposal_id = any($1) order by pf.path",
    )
    .bind(proposal_ids)
    .bind(project_id)
    .fetch_all(db)
    .await?;
    let mut found = Vec::new();
    for r in rows {
        let base = r.base_text.zip(r.base_layout);
        let reason = if r.draft_text.zip(r.draft_layout) != base {
            "draft_changed"
        } else if r.latest_text.zip(r.latest_layout) != base {
            "published_changed"
        } else {
            continue;
        };
        found.push(Conflict { proposal_id: r.proposal_id, path: r.path, reason });
    }
    Ok(found)
}

// ---- file entries ----

/// One file of a create or update request.
#[derive(Deserialize)]
struct Entry {
    path: String,
    text: Option<String>,
    layout: Option<String>,
    #[serde(default)]
    deleted: bool,
    /// Update only: drop the proposal's entry for this path.
    #[serde(default)]
    revert: bool,
}

struct Resolved {
    path: String,
    deleted: bool,
    text_hash: Option<Vec<u8>>,
    layout_hash: Option<Vec<u8>>,
}

/// What a list of entries means for a proposal: the rows to write, the paths to drop and the new blobs.
struct Plan {
    put: Vec<Resolved>,
    revert: Vec<String>,
    blobs: BTreeMap<Vec<u8>, String>,
}

fn sha(content: &str) -> Vec<u8> {
    Sha256::digest(content.as_bytes()).to_vec()
}

fn check_content(text: Option<&str>, layout: Option<&str>) -> Result<(), ApiError> {
    for (what, value) in [("text", text), ("layout", layout)] {
        if value.is_some_and(|v| v.contains('\0')) {
            return Err(ApiError::BadRequest(format!("{what} must not contain NUL characters")));
        }
    }
    if let Some(text) = text {
        validate_text(text)?;
    }
    if let Some(layout) = layout {
        validate_layout(layout)?;
    }
    Ok(())
}

type Hashes = (Vec<u8>, Vec<u8>);
/// `(path, deleted, text hash, layout hash)` of a proposal file.
type PlanRow = (String, bool, Option<Vec<u8>>, Option<Vec<u8>>);

/// Resolves the entries against the base revision (and, when updating, the proposal's current entries): an omitted
/// `text` or `layout` keeps the proposal's value, else the base's, else is empty. Entries that would not change
/// anything compared to the base, deletes of files the base does not have and bad paths are a 400.
async fn plan(
    db: &mut PgConnection,
    base: Option<Uuid>,
    proposal: Option<Uuid>,
    entries: Vec<Entry>,
) -> Result<Plan, ApiError> {
    if entries.len() > MAX_FILES {
        return Err(ApiError::BadRequest(format!("at most {MAX_FILES} files per request")));
    }
    let mut seen = HashSet::new();
    for e in &entries {
        validate_path(&e.path)?;
        if !seen.insert(e.path.as_str()) {
            return Err(ApiError::BadRequest(format!("{} is listed twice", e.path)));
        }
    }
    let paths: Vec<String> = entries.iter().map(|e| e.path.clone()).collect();
    let in_base: HashMap<String, Hashes> = match base {
        Some(revision) => sqlx::query_as(
            "select path, text_hash, layout_hash from revision_files where revision_id = $1 and path = any($2)",
        )
        .bind(revision)
        .bind(&paths)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .map(|(p, t, l): (String, Vec<u8>, Vec<u8>)| (p, (t, l)))
        .collect(),
        None => HashMap::new(),
    };
    let current: HashMap<String, Option<Hashes>> = match proposal {
        Some(id) => sqlx::query_as(
            "select path, text_hash, layout_hash from proposal_files where proposal_id = $1 and path = any($2)",
        )
        .bind(id)
        .bind(&paths)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .map(|(p, t, l): (String, Option<Vec<u8>>, Option<Vec<u8>>)| (p, t.zip(l)))
        .collect(),
        None => HashMap::new(),
    };

    let empty = sha("");
    let mut plan = Plan { put: Vec::new(), revert: Vec::new(), blobs: BTreeMap::new() };
    let mut no_ops = Vec::new();
    for e in entries {
        if e.revert {
            if e.text.is_some() || e.layout.is_some() || e.deleted {
                return Err(ApiError::BadRequest(format!("{}: revert cannot be combined with other fields", e.path)));
            }
            if proposal.is_none() {
                return Err(ApiError::BadRequest("revert is only possible when updating a proposal".into()));
            }
            if !current.contains_key(&e.path) {
                return Err(ApiError::BadRequest(format!("{}: the proposal has no entry to revert", e.path)));
            }
            plan.revert.push(e.path);
            continue;
        }
        if e.deleted {
            if e.text.is_some() || e.layout.is_some() {
                return Err(ApiError::BadRequest(format!("{}: a deleted file has no text or layout", e.path)));
            }
            if !in_base.contains_key(&e.path) {
                return Err(ApiError::BadRequest(format!(
                    "{}: cannot delete a file the base revision does not have",
                    e.path
                )));
            }
            plan.put.push(Resolved { path: e.path, deleted: true, text_hash: None, layout_hash: None });
            continue;
        }
        check_content(e.text.as_deref(), e.layout.as_deref())?;
        let fallback = current.get(&e.path).cloned().flatten().or_else(|| in_base.get(&e.path).cloned());
        let mut hash_of = |given: Option<String>, old: Option<&Vec<u8>>| match given {
            Some(content) => {
                let hash = sha(&content);
                plan.blobs.insert(hash.clone(), content);
                hash
            }
            None => match old {
                Some(hash) => hash.clone(),
                None => {
                    plan.blobs.insert(empty.clone(), String::new());
                    empty.clone()
                }
            },
        };
        let text_hash = hash_of(e.text, fallback.as_ref().map(|f| &f.0));
        let layout_hash = hash_of(e.layout, fallback.as_ref().map(|f| &f.1));
        if in_base.get(&e.path) == Some(&(text_hash.clone(), layout_hash.clone())) {
            no_ops.push(e.path);
            continue;
        }
        plan.put.push(Resolved {
            path: e.path,
            deleted: false,
            text_hash: Some(text_hash),
            layout_hash: Some(layout_hash),
        });
    }
    if !no_ops.is_empty() {
        return Err(ApiError::BadRequest(format!(
            "these files are identical to the base revision, so they change nothing: {}",
            no_ops.join(", ")
        )));
    }
    Ok(plan)
}

/// Writes the plan: new blobs, then the entries (replacing those of the same paths).
async fn store(db: &mut PgConnection, proposal_id: Uuid, plan: &Plan) -> Result<(), ApiError> {
    if !plan.blobs.is_empty() {
        let hashes: Vec<&[u8]> = plan.blobs.keys().map(Vec::as_slice).collect();
        let contents: Vec<&str> = plan.blobs.values().map(String::as_str).collect();
        sqlx::query(
            "insert into blobs (hash, content) select * from unnest($1::bytea[], $2::text[]) \
             on conflict do nothing",
        )
        .bind(&hashes)
        .bind(&contents)
        .execute(&mut *db)
        .await?;
    }
    let touched: Vec<&str> =
        plan.put.iter().map(|r| r.path.as_str()).chain(plan.revert.iter().map(String::as_str)).collect();
    sqlx::query("delete from proposal_files where proposal_id = $1 and path = any($2)")
        .bind(proposal_id)
        .bind(&touched)
        .execute(&mut *db)
        .await?;
    let paths: Vec<&str> = plan.put.iter().map(|r| r.path.as_str()).collect();
    let texts: Vec<Option<&[u8]>> = plan.put.iter().map(|r| r.text_hash.as_deref()).collect();
    let layouts: Vec<Option<&[u8]>> = plan.put.iter().map(|r| r.layout_hash.as_deref()).collect();
    let deleted: Vec<bool> = plan.put.iter().map(|r| r.deleted).collect();
    sqlx::query(
        "insert into proposal_files (proposal_id, path, text_hash, layout_hash, deleted) \
         select $1, t.path, t.th, t.lh, t.d from unnest($2::text[], $3::bytea[], $4::bytea[], $5::bool[]) \
         as t(path, th, lh, d)",
    )
    .bind(proposal_id)
    .bind(&paths)
    .bind(&texts)
    .bind(&layouts)
    .bind(&deleted)
    .execute(&mut *db)
    .await?;
    Ok(())
}

fn check_title(title: &str) -> Result<&str, ApiError> {
    let title = title.trim();
    if !(1..=MAX_TITLE).contains(&title.chars().count()) {
        return Err(ApiError::BadRequest(format!("title must be 1 to {MAX_TITLE} characters")));
    }
    Ok(title)
}

fn check_description(description: &str) -> Result<(), ApiError> {
    if description.chars().count() > MAX_DESCRIPTION {
        return Err(ApiError::BadRequest(format!("description must be at most {MAX_DESCRIPTION} characters")));
    }
    Ok(())
}

// ---- reading ----

/// The full document of a proposal: the shared fields, description, files with their change and size, conflicts
/// (only while open) and the close info.
async fn detail(db: &PgPool, project_id: Uuid, row: &Row) -> Result<Value, ApiError> {
    let files: Vec<(String, bool, bool, Option<i32>)> = sqlx::query_as(
        "select pf.path, pf.deleted, bf.path is not null, octet_length(t.content) \
         from proposal_files pf join proposals p on p.id = pf.proposal_id \
         left join revisions br on br.project_id = p.project_id and br.number = p.base_revision \
         left join revision_files bf on bf.revision_id = br.id and bf.path = pf.path \
         left join blobs t on t.hash = pf.text_hash \
         where pf.proposal_id = $1 order by pf.path",
    )
    .bind(row.id)
    .fetch_all(db)
    .await?;
    let found = if row.is_open() { conflicts(db, project_id, &[row.id]).await? } else { Vec::new() };
    let mut value = row.to_json();
    value["description"] = json!(row.description);
    value["files"] = files
        .into_iter()
        .map(|(path, deleted, in_base, size)| {
            let change = if deleted {
                "deleted"
            } else if in_base {
                "modified"
            } else {
                "added"
            };
            json!({ "path": path, "change": change, "size": size })
        })
        .collect();
    value["conflicts"] = found.iter().map(|c| json!({ "path": c.path, "reason": c.reason })).collect();
    value["closed"] = row.closed_json();
    Ok(value)
}

#[derive(Deserialize)]
struct ListQuery {
    status: Option<String>,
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
    let status = query.status.as_deref().unwrap_or("open");
    if !["open", "closed", "all"].contains(&status) {
        return Err(ApiError::BadRequest("status: open, closed or all".into()));
    }
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(ApiError::BadRequest(format!("limit must be 1 to {MAX_LIMIT}")));
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "{SELECT} where p.project_id = $1 and ($4::int is null or p.number < $4) \
         and ($2 = 'all' or ($2 = 'open' and p.status = 'open') or ($2 = 'closed' and p.status <> 'open')) \
         order by p.number desc limit $3"
    ))
    .bind(id)
    .bind(status)
    .bind(limit)
    .bind(query.before)
    .fetch_all(&state.db)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let counts: Vec<(Uuid, i64, i64, i64)> = sqlx::query_as(
        "select pf.proposal_id, count(*) filter (where not pf.deleted and bf.path is null), \
                count(*) filter (where not pf.deleted and bf.path is not null), count(*) filter (where pf.deleted) \
         from proposal_files pf join proposals p on p.id = pf.proposal_id \
         left join revisions br on br.project_id = p.project_id and br.number = p.base_revision \
         left join revision_files bf on bf.revision_id = br.id and bf.path = pf.path \
         where pf.proposal_id = any($1) group by pf.proposal_id",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let counts: HashMap<Uuid, (i64, i64, i64)> = counts.into_iter().map(|(i, a, m, d)| (i, (a, m, d))).collect();
    let open: Vec<Uuid> = rows.iter().filter(|r| r.is_open()).map(|r| r.id).collect();
    let conflicting: HashSet<Uuid> =
        conflicts(&state.db, id, &open).await?.into_iter().map(|c| c.proposal_id).collect();
    Ok(Json(
        rows.iter()
            .map(|r| {
                let (added, modified, deleted) = counts.get(&r.id).copied().unwrap_or_default();
                let mut v = r.to_json();
                v["files"] = json!({ "added": added, "modified": modified, "deleted": deleted });
                v["conflicts"] = json!(conflicting.contains(&r.id));
                v
            })
            .collect(),
    ))
}

async fn show(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let row = load(&state.db, id, number, false).await?;
    Ok(Json(detail(&state.db, id, &row).await?))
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
    let row = load(&state.db, id, number, false).await?;
    let own: (bool, Option<String>, Option<String>) = sqlx::query_as(
        "select pf.deleted, t.content, l.content from proposal_files pf \
         left join blobs t on t.hash = pf.text_hash left join blobs l on l.hash = pf.layout_hash \
         where pf.proposal_id = $1 and pf.path = $2",
    )
    .bind(row.id)
    .bind(&query.path)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::not_found("the proposal does not change this file"))?;
    let base: Option<(String, String)> = match row.base_revision {
        Some(revision) => {
            sqlx::query_as(
                "select t.content, l.content from revisions r \
                 join revision_files f on f.revision_id = r.id join blobs t on t.hash = f.text_hash \
                 join blobs l on l.hash = f.layout_hash where r.project_id = $1 and r.number = $2 and f.path = $3",
            )
            .bind(id)
            .bind(revision)
            .bind(&query.path)
            .fetch_optional(&state.db)
            .await?
        }
        None => None,
    };
    let change = match (own.0, base.is_some()) {
        (true, _) => "deleted",
        (false, true) => "modified",
        (false, false) => "added",
    };
    let (base_text, base_layout) = base.unwrap_or_default();
    let text = own.1.unwrap_or_default();
    let diagnostics = diagnostics(text.clone()).await?;
    Ok(Json(json!({ "path": query.path, "change": change, "text": text, "layout": own.2.unwrap_or_default(),
        "base_text": base_text, "base_layout": base_layout, "diagnostics": diagnostics })))
}

#[derive(Deserialize)]
struct DiffQuery {
    against: Option<String>,
}

/// The changes the proposal makes: against its base revision (default) or against the current draft (what
/// applying it would change there). Only the paths of the proposal appear.
async fn diff(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<DiffQuery>,
) -> Result<Json<Value>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let row = load(&state.db, id, number, false).await?;
    let base = match query.against.as_deref() {
        None | Some("base") => {
            let mut conn = state.db.acquire().await?;
            revision_of(&mut conn, id, row.base_revision).await?.map_or(Source::Empty, Source::Revision)
        }
        Some("draft") => Source::Draft,
        Some(_) => return Err(ApiError::BadRequest("against: base or draft".into())),
    };
    let paths: Vec<String> = sqlx::query_scalar("select path from proposal_files where proposal_id = $1 order by path")
        .bind(row.id)
        .fetch_all(&state.db)
        .await?;
    Ok(Json(compute_diff(&state.db, id, base, Source::Proposal(row.id), Some(&paths)).await?))
}

// ---- writing ----

#[derive(Deserialize)]
struct Create {
    title: String,
    #[serde(default)]
    description: String,
    /// Required, `null` for "based on the empty project".
    base_revision: Value,
    files: Vec<Entry>,
}

async fn create(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Commenter)?;
    let user = actor(&user)?;
    let title = check_title(&body.title)?;
    check_description(&body.description)?;
    let base_number = match &body.base_revision {
        Value::Null => None,
        v => Some(
            v.as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .ok_or_else(|| ApiError::BadRequest("base_revision must be a revision number or null".into()))?,
        ),
    };
    if body.files.is_empty() {
        return Err(ApiError::BadRequest("a proposal needs at least one file".into()));
    }

    let mut tx = state.db.begin().await?;
    // Serializes the numbering of one project (publishes take the same lock).
    sqlx::query("select id from projects where id = $1 for update").bind(id).fetch_one(&mut *tx).await?;
    let base = revision_of(&mut tx, id, base_number).await?;
    let plan = plan(&mut tx, base, None, body.files).await?;
    let proposal_id = Uuid::now_v7();
    let number: i32 = sqlx::query_scalar("select coalesce(max(number), 0) + 1 from proposals where project_id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query(
        "insert into proposals (id, project_id, number, title, description, status, base_revision, created_by, \
         created_by_token_id) values ($1, $2, $3, $4, $5, 'open', $6, $7, $8)",
    )
    .bind(proposal_id)
    .bind(id)
    .bind(number)
    .bind(title)
    .bind(&body.description)
    .bind(base_number)
    .bind(user.id)
    .bind(user.token_id())
    .execute(&mut *tx)
    .await?;
    store(&mut tx, proposal_id, &plan).await?;
    tx.commit().await?;
    emit(&state, Event::ProposalCreated { project_id: id, number, author_id: user.id, token_id: user.token_id() });
    let row = load(&state.db, id, number, false).await?;
    Ok((StatusCode::CREATED, Json(detail(&state.db, id, &row).await?)))
}

#[derive(Deserialize)]
struct Update {
    title: Option<String>,
    description: Option<String>,
    files: Option<Vec<Entry>>,
}

/// Edits an open proposal before it is published: title, description, and its files (the listed entries replace
/// the proposal's entries of those paths; `{path, revert: true}` drops one; an omitted `text` or `layout` keeps
/// the proposal's current value).
async fn update(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Update>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Commenter)?;
    let title = body.title.as_deref().map(check_title).transpose()?;
    if let Some(d) = &body.description {
        check_description(d)?;
    }
    if title.is_none() && body.description.is_none() && body.files.is_none() {
        return Err(ApiError::BadRequest("nothing to change: send title, description or files".into()));
    }
    if body.files.as_ref().is_some_and(Vec::is_empty) {
        return Err(ApiError::BadRequest("files must not be empty".into()));
    }

    let mut tx = state.db.begin().await?;
    let row = load(&mut *tx, id, number, true).await?;
    require_edit(&row, &access, &user)?;
    require_open(&row)?;
    if let Some(entries) = body.files {
        let base = revision_of(&mut tx, id, row.base_revision).await?;
        let plan = plan(&mut tx, base, Some(row.id), entries).await?;
        store(&mut tx, row.id, &plan).await?;
        let left: i64 = sqlx::query_scalar("select count(*) from proposal_files where proposal_id = $1")
            .bind(row.id)
            .fetch_one(&mut *tx)
            .await?;
        if left == 0 {
            return Err(ApiError::BadRequest(
                "a proposal needs at least one file: reject or withdraw it instead".into(),
            ));
        }
    }
    sqlx::query(
        "update proposals set title = coalesce($2, title), description = coalesce($3, description), \
                updated_at = now() where id = $1",
    )
    .bind(row.id)
    .bind(title)
    .bind(&body.description)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Proposals });
    let row = load(&state.db, id, number, false).await?;
    Ok(Json(detail(&state.db, id, &row).await?))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Publish,
    Draft,
}

#[derive(Deserialize)]
struct Apply {
    mode: Mode,
    message: Option<String>,
    #[serde(default)]
    overwrite: bool,
}

/// Puts the proposal's files into the draft: creates, updates (only when text or layout differ) and deletes.
/// Comment threads of a changed file follow its renames like on a normal save.
async fn apply_files(
    tx: &mut PgConnection,
    project_id: Uuid,
    proposal_id: Uuid,
    by: Uuid,
    by_token: Option<Uuid>,
) -> Result<(), ApiError> {
    let items: Vec<PlanRow> = sqlx::query_as(
        "select path, deleted, text_hash, layout_hash from proposal_files where proposal_id = $1 order by path",
    )
    .bind(proposal_id)
    .fetch_all(&mut *tx)
    .await?;
    for (path, deleted, text_hash, layout_hash) in items {
        if deleted {
            sqlx::query("delete from files where project_id = $1 and path = $2")
                .bind(project_id)
                .bind(&path)
                .execute(&mut *tx)
                .await?;
            continue;
        }
        let existing: Option<Uuid> =
            sqlx::query_scalar("select id from files where project_id = $1 and path = $2 for update")
                .bind(project_id)
                .bind(&path)
                .fetch_optional(&mut *tx)
                .await?;
        let Some(file_id) = existing else {
            sqlx::query(
                "insert into files (id, project_id, path, text, layout, updated_by, updated_by_token_id) \
                 select $1, $2, $3, t.content, l.content, $6, $7 from blobs t, blobs l \
                 where t.hash = $4 and l.hash = $5",
            )
            .bind(Uuid::now_v7())
            .bind(project_id)
            .bind(&path)
            .bind(&text_hash)
            .bind(&layout_hash)
            .bind(by)
            .bind(by_token)
            .execute(&mut *tx)
            .await?;
            continue;
        };
        let old_text: Option<String> = if comments::has_threads(&mut *tx, file_id).await? {
            sqlx::query_scalar("select text from files where id = $1").bind(file_id).fetch_optional(&mut *tx).await?
        } else {
            None
        };
        let updated = sqlx::query(
            "update files f set text = t.content, layout = l.content, version = f.version + 1, updated_at = now(), \
                    updated_by = $4, updated_by_token_id = $5 \
             from blobs t, blobs l where f.id = $1 and t.hash = $2 and l.hash = $3 \
               and (f.text <> t.content or f.layout <> l.content)",
        )
        .bind(file_id)
        .bind(&text_hash)
        .bind(&layout_hash)
        .bind(by)
        .bind(by_token)
        .execute(&mut *tx)
        .await?;
        if let (Some(old), 1) = (old_text, updated.rows_affected()) {
            let new: String = sqlx::query_scalar("select content from blobs where hash = $1")
                .bind(&text_hash)
                .fetch_one(&mut *tx)
                .await?;
            if old != new {
                comments::follow_renames(&mut *tx, file_id, old, new).await?;
            }
        }
    }
    Ok(())
}

/// Applies an open proposal (editor): see the module docs for the conflict rule. In one transaction the files go
/// into the draft (versions + 1) and, with `mode: publish`, the whole draft is published as a revision (so other
/// unpublished draft changes are part of it).
async fn apply(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Apply>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    access.require(Role::Editor)?;
    let user = actor(&user)?;
    let by_token = user.token_id();

    let mut tx = state.db.begin().await?;
    // The project first (like publishing), then the proposal.
    sqlx::query("select id from projects where id = $1 for update").bind(id).fetch_one(&mut *tx).await?;
    let row = load(&mut *tx, id, number, true).await?;
    require_open(&row)?;
    let message = match (body.mode, &body.message) {
        (Mode::Publish, Some(m)) => Some(validate_message(m)?.to_owned()),
        (Mode::Publish, None) => Some(validate_message(&row.title)?.to_owned()),
        (Mode::Draft, _) => None,
    };
    if !body.overwrite {
        let found = conflicts(&mut *tx, id, &[row.id]).await?;
        if !found.is_empty() {
            return Err(ApiError::DraftConflicts(found.into_iter().map(|c| (c.path, c.reason)).collect()));
        }
    }
    apply_files(&mut tx, id, row.id, user.id, by_token).await?;
    sqlx::query("update projects set updated_at = now() where id = $1").bind(id).execute(&mut *tx).await?;
    let published = match message {
        Some(message) => Some(publish_draft(&mut tx, id, &message, Some(user.id), by_token, Some(row.id)).await?),
        None => None,
    };
    sqlx::query(
        "update proposals set status = 'applied', closed_at = now(), closed_by = $2, closed_by_token_id = $3, \
                applied_revision = $4, updated_at = now() where id = $1",
    )
    .bind(row.id)
    .bind(user.id)
    .bind(by_token)
    .bind(published.map(|(_, n)| n))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    emit(&state, Event::ProposalApplied { project_id: id, number, actor_id: user.id, token_id: by_token });
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Files });
    if let Some((revision_id, revision)) = published {
        emit(
            &state,
            Event::RevisionPublished {
                project_id: id,
                revision_id,
                number: revision,
                author_id: Some(user.id),
                token_id: by_token,
            },
        );
    }
    let row = load(&state.db, id, number, false).await?;
    Ok(Json(detail(&state.db, id, &row).await?))
}

#[derive(Default, Deserialize)]
struct Reason {
    reason: Option<String>,
}

/// An optional JSON body: empty means the default.
fn optional_json<T: DeserializeOwned + Default>(bytes: &Bytes) -> Result<T, ApiError> {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(T::default());
    }
    serde_json::from_slice(bytes).map_err(|e| ApiError::BadRequest(format!("request body: {e}")))
}

/// Closes an open proposal as `rejected` (editor, with an optional reason) or `withdrawn` (its author).
async fn close(
    state: &AppState,
    id: Uuid,
    number: i32,
    user: Option<User>,
    token: Option<String>,
    status: &'static str,
    body: &Bytes,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let reason = optional_json::<Reason>(body)?.reason.map(|r| r.trim().to_owned()).filter(|r| !r.is_empty());
    if reason.as_ref().is_some_and(|r| r.chars().count() > MAX_REASON) {
        return Err(ApiError::BadRequest(format!("reason must be at most {MAX_REASON} characters")));
    }
    let rejecting = status == "rejected";
    access.require(if rejecting { Role::Editor } else { Role::Commenter })?;
    let user = actor(&user)?;
    let mut tx = state.db.begin().await?;
    let row = load(&mut *tx, id, number, true).await?;
    if !rejecting && row.created_by != Some(user.id) {
        return Err(ApiError::Forbidden("only the author can withdraw a proposal".into()));
    }
    require_open(&row)?;
    sqlx::query(
        "update proposals set status = $2, closed_at = now(), closed_by = $3, closed_by_token_id = $4, \
                close_reason = $5, updated_at = now() where id = $1",
    )
    .bind(row.id)
    .bind(status)
    .bind(user.id)
    .bind(user.token_id())
    .bind(&reason)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let (project_id, actor_id, token_id) = (id, user.id, user.token_id());
    emit(
        state,
        if rejecting {
            Event::ProposalRejected { project_id, number, actor_id, token_id }
        } else {
            Event::ProjectChanged { project_id, what: Changed::Proposals }
        },
    );
    let row = load(&state.db, id, number, false).await?;
    Ok(Json(detail(&state.db, id, &row).await?))
}

async fn reject(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    close(&state, id, number, user, token, "rejected", &body).await
}

async fn withdraw(
    State(state): State<AppState>,
    P((id, number)): P<(Uuid, i32)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    close(&state, id, number, user, token, "withdrawn", &body).await
}
