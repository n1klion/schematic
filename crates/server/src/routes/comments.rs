//! Comment threads anchored to a table or a column of a schema file: create, reply, edit, delete, resolve.
//!
//! A thread keeps its anchor (`table_id`, `column_name`) as text. Saving a file moves the anchors of renamed
//! tables and columns (`follow_renames`, called from the save handler in the same transaction). Whether an anchor
//! still exists is not stored but computed on every read against the current draft text.

use std::collections::{HashMap, HashSet};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use schematic_core::diff::{ChangeKind, Object, diff};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use super::files::rfc3339;
use crate::AppState;
use crate::access::{Access, Role, project_access};
use crate::auth::{MaybeUser, User, agent_json};
use crate::error::ApiError;
use crate::events::{Changed, Event, emit};
use crate::extract::{J, P, Q, ShareToken};

const MAX_BODY: usize = 10_000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/counts", get(counts))
        .route("/{thread_id}/replies", post(reply))
        .route("/{thread_id}/resolve", post(resolve))
        .route("/{thread_id}/reopen", post(reopen))
        .route("/{thread_id}/{comment_id}", patch(edit).delete(remove))
}

fn clean_body(body: &str) -> Result<&str, ApiError> {
    let body = body.trim();
    if !(1..=MAX_BODY).contains(&body.chars().count()) {
        return Err(ApiError::BadRequest(format!("body must be 1 to {MAX_BODY} characters")));
    }
    Ok(body)
}

fn blocking_err(e: tokio::task::JoinError) -> ApiError {
    ApiError::Internal(e.into())
}

// ---- anchors ----

/// Table id → names of its columns, for one parsed file.
type Anchors = HashMap<String, HashSet<String>>;

fn anchors_of(text: &str) -> Anchors {
    let schema = schematic_core::parse(text);
    schema.tables.iter().map(|t| (t.id.clone(), t.columns.iter().map(|c| c.name.clone()).collect())).collect()
}

/// Resolves the table of a new thread to its id: the id itself, or else a name (`users`, `billing.invoices`) that
/// is unambiguous across the databases of the file.
fn resolve_anchor(text: &str, table: &str, column: Option<&str>) -> Result<(String, Option<String>), String> {
    let schema = schematic_core::parse(text);
    let table_id = if schema.tables.iter().any(|t| t.id == table) {
        table.to_owned()
    } else {
        let named: Vec<_> = schema
            .tables
            .iter()
            .filter(|t| t.name == table || t.schema.as_deref().is_some_and(|s| format!("{s}.{}", t.name) == table))
            .map(|t| t.id.as_str())
            .collect();
        match named.as_slice() {
            [] => return Err(format!("table {table:?} does not exist in the file")),
            [one] => (*one).to_owned(),
            many => return Err(format!("table name {table:?} is ambiguous, use one of: {}", many.join(", "))),
        }
    };
    if let Some(column) = column {
        let t = schema.tables.iter().find(|t| t.id == table_id).expect("resolved above");
        if !t.columns.iter().any(|c| c.name == column) {
            return Err(format!("column {column:?} does not exist in table {table_id}"));
        }
    }
    Ok((table_id, column.map(str::to_owned)))
}

/// Moves the threads of `file_id` along the renames between `old_text` and `new_text`: a renamed table moves all
/// its threads, a renamed column moves its own (also when its table was renamed too). Runs in the transaction of
/// the file save, so the anchors never disagree with the saved text. Returns the diagnostics of `new_text`, which
/// the save needs anyway (one parse of each text, in one blocking task).
pub(super) async fn follow_renames(
    tx: &mut PgConnection,
    file_id: Uuid,
    old_text: String,
    new_text: String,
) -> Result<Value, ApiError> {
    let (diagnostics, tables, columns) = tokio::task::spawn_blocking(move || {
        let old = schematic_core::parse(&old_text);
        let new = schematic_core::parse(&new_text);
        let d = diff(&old, &new);
        let tables: HashMap<String, String> = d
            .changes
            .iter()
            .filter(|c| c.object == Object::Table && c.kind == ChangeKind::Renamed)
            .filter_map(|c| Some((c.renamed_from.clone()?, c.id.clone())))
            .collect();
        // Column id → (table id, column name) in the new text. The longest matching table id wins, because
        // an inline embed `db.coll.field` is both a table id and a column id.
        let columns: HashMap<String, (String, String)> = d
            .column_renames()
            .into_iter()
            .filter_map(|(from, to)| {
                let t = new
                    .tables
                    .iter()
                    .filter(|t| to.strip_prefix(&t.id).is_some_and(|r| r.starts_with('.')))
                    .filter(|t| t.columns.iter().any(|c| to[t.id.len() + 1..] == c.name))
                    .max_by_key(|t| t.id.len())?;
                Some((from, (t.id.clone(), to[t.id.len() + 1..].to_owned())))
            })
            .collect();
        (serde_json::to_value(&new.diagnostics), tables, columns)
    })
    .await
    .map_err(blocking_err)?;
    let diagnostics = diagnostics.map_err(|e| ApiError::Internal(e.into()))?;
    if tables.is_empty() && columns.is_empty() {
        return Ok(diagnostics);
    }

    let threads: Vec<(Uuid, String, Option<String>)> =
        sqlx::query_as("select id, table_id, column_name from comment_threads where file_id = $1")
            .bind(file_id)
            .fetch_all(&mut *tx)
            .await?;
    for (id, table_id, column) in threads {
        let moved = match &column {
            Some(c) => columns
                .get(&format!("{table_id}.{c}"))
                .cloned()
                .or_else(|| tables.get(&table_id).map(|t| (t.clone(), c.clone())))
                .map(|(t, c)| (t, Some(c))),
            None => tables.get(&table_id).map(|t| (t.clone(), None)),
        };
        if let Some((new_table, new_column)) = moved
            && (new_table != table_id || new_column != column)
        {
            sqlx::query("update comment_threads set table_id = $2, column_name = $3 where id = $1")
                .bind(id)
                .bind(new_table)
                .bind(new_column)
                .execute(&mut *tx)
                .await?;
        }
    }
    Ok(diagnostics)
}

/// Whether the file has threads, i.e. whether a save has to compare the old and new text.
pub(super) async fn has_threads(tx: &mut PgConnection, file_id: Uuid) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar("select exists (select 1 from comment_threads where file_id = $1)")
        .bind(file_id)
        .fetch_one(&mut *tx)
        .await?)
}

// ---- reading ----

#[derive(sqlx::FromRow)]
struct ThreadRow {
    id: Uuid,
    file_id: Option<Uuid>,
    file_path: String,
    table_id: String,
    column_name: Option<String>,
    created_by: Option<Uuid>,
    created_by_name: Option<String>,
    created_at: OffsetDateTime,
    resolved_at: Option<OffsetDateTime>,
    resolved_by: Option<Uuid>,
    resolved_by_name: Option<String>,
}

#[derive(sqlx::FromRow)]
struct CommentRow {
    id: Uuid,
    thread_id: Uuid,
    author_id: Option<Uuid>,
    author_name: Option<String>,
    agent_id: Option<Uuid>,
    agent_name: Option<String>,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    deleted_at: Option<OffsetDateTime>,
}

fn user_ref(id: Option<Uuid>, name: Option<String>) -> Value {
    match (id, name) {
        (Some(id), Some(name)) => json!({ "id": id, "name": name }),
        _ => Value::Null,
    }
}

fn comment_json(c: &CommentRow) -> Value {
    let deleted = c.deleted_at.is_some();
    json!({
        "id": c.id,
        "author": user_ref(c.author_id, c.author_name.clone()),
        "agent": agent_json(c.agent_id, c.agent_name.clone()),
        "body": if deleted { None } else { Some(&c.body) },
        "created_at": rfc3339(c.created_at),
        "edited_at": c.edited_at.map(rfc3339),
        "deleted": deleted,
    })
}

const SELECT_COMMENT: &str = "select c.id, c.thread_id, c.author_id, u.name as author_name, \
    c.author_token_id as agent_id, k.name as agent_name, c.body, c.created_at, c.edited_at, c.deleted_at \
    from comments c left join users u on u.id = c.author_id left join api_tokens k on k.id = c.author_token_id";

#[derive(Clone, Copy, PartialEq)]
enum Status {
    Open,
    Resolved,
    All,
}

#[derive(Default)]
struct Filter {
    file_id: Option<Uuid>,
    thread_id: Option<Uuid>,
    status: Option<Status>,
    anchor_status: Option<String>,
}

fn anchor_status(row: &ThreadRow, files: &HashMap<Uuid, Anchors>) -> &'static str {
    let Some(anchors) = row.file_id.and_then(|f| files.get(&f)) else {
        return "missing_file";
    };
    match (anchors.get(&row.table_id), &row.column_name) {
        (None, _) => "missing_table",
        (Some(columns), Some(c)) if !columns.contains(c) => "missing_column",
        _ => "ok",
    }
}

/// Threads of a project with their comments, newest activity first. Each involved file is parsed once.
async fn load_threads(db: &PgPool, project_id: Uuid, filter: Filter) -> Result<Vec<Value>, ApiError> {
    let status = filter.status.unwrap_or(Status::All);
    let rows: Vec<ThreadRow> = sqlx::query_as(
        "select t.id, t.file_id, t.file_path, t.table_id, t.column_name, t.created_by, cu.name as created_by_name, \
                t.created_at, t.resolved_at, t.resolved_by, ru.name as resolved_by_name \
         from comment_threads t left join users cu on cu.id = t.created_by left join users ru on ru.id = t.resolved_by \
         where t.project_id = $1 and ($2::uuid is null or t.file_id = $2) and ($3::uuid is null or t.id = $3) \
           and ($4 = 'all' or ($4 = 'open' and t.resolved_at is null) or ($4 = 'resolved' and t.resolved_at is not null))",
    )
    .bind(project_id)
    .bind(filter.file_id)
    .bind(filter.thread_id)
    .bind(match status {
        Status::Open => "open",
        Status::Resolved => "resolved",
        Status::All => "all",
    })
    .fetch_all(db)
    .await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let file_ids: Vec<Uuid> = rows.iter().filter_map(|r| r.file_id).collect::<HashSet<_>>().into_iter().collect();
    let texts: Vec<(Uuid, String)> =
        sqlx::query_as("select id, text from files where id = any($1)").bind(&file_ids).fetch_all(db).await?;
    let files: HashMap<Uuid, Anchors> =
        tokio::task::spawn_blocking(move || texts.into_iter().map(|(id, text)| (id, anchors_of(&text))).collect())
            .await
            .map_err(blocking_err)?;

    let thread_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let comments: Vec<CommentRow> =
        sqlx::query_as(&format!("{SELECT_COMMENT} where c.thread_id = any($1) order by c.created_at, c.id"))
            .bind(&thread_ids)
            .fetch_all(db)
            .await?;
    let mut by_thread: HashMap<Uuid, Vec<CommentRow>> = HashMap::new();
    for c in comments {
        by_thread.entry(c.thread_id).or_default().push(c);
    }

    let mut out = Vec::new();
    for row in rows {
        let status = anchor_status(&row, &files);
        if filter.anchor_status.as_deref().is_some_and(|f| f != status) {
            continue;
        }
        let comments = by_thread.remove(&row.id).unwrap_or_default();
        let last_activity = comments
            .iter()
            .flat_map(|c| [Some(c.created_at), c.edited_at, c.deleted_at])
            .chain([Some(row.created_at), row.resolved_at])
            .flatten()
            .max()
            .unwrap_or(row.created_at);
        out.push((
            last_activity,
            json!({
                "id": row.id,
                "file_id": row.file_id,
                "file_path": row.file_path,
                "anchor": { "table": row.table_id, "column": row.column_name },
                "anchor_status": status,
                "created_by": user_ref(row.created_by, row.created_by_name),
                "created_at": rfc3339(row.created_at),
                "resolved_at": row.resolved_at.map(rfc3339),
                "resolved_by": user_ref(row.resolved_by, row.resolved_by_name),
                "comments": comments.iter().map(comment_json).collect::<Vec<_>>(),
                "last_activity_at": rfc3339(last_activity),
            }),
        ));
    }
    out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    Ok(out.into_iter().map(|(_, v)| v).collect())
}

async fn one_thread(db: &PgPool, project_id: Uuid, thread_id: Uuid) -> Result<Value, ApiError> {
    load_threads(db, project_id, Filter { thread_id: Some(thread_id), ..Filter::default() })
        .await?
        .pop()
        .ok_or_else(|| ApiError::not_found("thread not found"))
}

#[derive(Deserialize)]
struct ListQuery {
    file_id: Option<Uuid>,
    status: Option<String>,
    anchor_status: Option<String>,
}

async fn list(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<ListQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let status = match query.status.as_deref() {
        None | Some("open") => Status::Open,
        Some("resolved") => Status::Resolved,
        Some("all") => Status::All,
        Some(_) => return Err(ApiError::BadRequest("status must be open, resolved or all".into())),
    };
    if let Some(a) = &query.anchor_status
        && !["ok", "missing_column", "missing_table", "missing_file"].contains(&a.as_str())
    {
        return Err(ApiError::BadRequest(
            "anchor_status must be ok, missing_column, missing_table or missing_file".into(),
        ));
    }
    let filter =
        Filter { file_id: query.file_id, thread_id: None, status: Some(status), anchor_status: query.anchor_status };
    Ok(Json(load_threads(&state.db, id, filter).await?))
}

#[derive(Deserialize)]
struct CountsQuery {
    file_id: Option<Uuid>,
}

/// Open threads per anchor, for the markers on the canvas. Pure SQL: no file is parsed, so a marker may belong
/// to an anchor that is gone (see `anchor_status` of the list).
async fn counts(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    Q(query): Q<CountsQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let rows: Vec<(Option<Uuid>, String, Option<String>, i64)> = sqlx::query_as(
        "select file_id, table_id, column_name, count(*) from comment_threads \
         where project_id = $1 and resolved_at is null and ($2::uuid is null or file_id = $2) \
         group by file_id, table_id, column_name order by table_id, column_name nulls first, file_id",
    )
    .bind(id)
    .bind(query.file_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(file_id, table, column, open)| json!({ "file_id": file_id, "table": table, "column": column, "open": open }))
            .collect(),
    ))
}

// ---- writing ----

/// The signed-in user with at least the commenter role (anonymous share-link callers are capped at viewer).
fn commenter(access: &Access, user: Option<User>) -> Result<User, ApiError> {
    access.require(Role::Commenter)?;
    user.ok_or(ApiError::Unauthorized)
}

#[derive(Deserialize)]
struct Create {
    file_id: Uuid,
    table: String,
    column: Option<String>,
    body: String,
}

async fn create(
    State(state): State<AppState>,
    P(id): P<Uuid>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let user = commenter(&access, user)?;
    let text = clean_body(&body.body)?.to_owned();
    let table = body.table.trim().to_owned();
    let column = body.column.as_deref().map(str::trim);
    if table.is_empty() || column == Some("") {
        return Err(ApiError::BadRequest("table and column must not be empty".into()));
    }
    let file: Option<(String, String)> =
        sqlx::query_as("select path, text from files where id = $1 and project_id = $2")
            .bind(body.file_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let (path, file_text) = file.ok_or_else(|| ApiError::BadRequest("file_id: no such file in this project".into()))?;
    let column = column.map(str::to_owned);
    let (table_id, column) = tokio::task::spawn_blocking(move || resolve_anchor(&file_text, &table, column.as_deref()))
        .await
        .map_err(blocking_err)?
        .map_err(ApiError::BadRequest)?;

    let (thread_id, comment_id) = (Uuid::now_v7(), Uuid::now_v7());
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "insert into comment_threads (id, project_id, file_id, file_path, table_id, column_name, created_by) \
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(thread_id)
    .bind(id)
    .bind(body.file_id)
    .bind(path)
    .bind(table_id)
    .bind(column)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("insert into comments (id, thread_id, author_id, author_token_id, body) values ($1, $2, $3, $4, $5)")
        .bind(comment_id)
        .bind(thread_id)
        .bind(user.id)
        .bind(user.token_id())
        .bind(&text)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    emit(
        &state,
        Event::ThreadCreated { project_id: id, thread_id, comment_id, author_id: user.id, token_id: user.token_id() },
    );
    Ok((StatusCode::CREATED, Json(one_thread(&state.db, id, thread_id).await?)))
}

#[derive(Deserialize)]
struct BodyOnly {
    body: String,
}

async fn thread_exists(db: &PgPool, project_id: Uuid, thread_id: Uuid) -> Result<(), ApiError> {
    let found: bool =
        sqlx::query_scalar("select exists (select 1 from comment_threads where id = $1 and project_id = $2)")
            .bind(thread_id)
            .bind(project_id)
            .fetch_one(db)
            .await?;
    found.then_some(()).ok_or_else(|| ApiError::not_found("thread not found"))
}

async fn reply(
    State(state): State<AppState>,
    P((id, thread_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<BodyOnly>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let user = commenter(&access, user)?;
    let text = clean_body(&body.body)?;
    thread_exists(&state.db, id, thread_id).await?;
    let comment_id = Uuid::now_v7();
    // A reply to a resolved thread leaves it resolved.
    let inserted = sqlx::query(
        "insert into comments (id, thread_id, author_id, author_token_id, body) values ($1, $2, $3, $4, $5)",
    )
    .bind(comment_id)
    .bind(thread_id)
    .bind(user.id)
    .bind(user.token_id())
    .bind(text)
    .execute(&state.db)
    .await;
    match inserted {
        Err(sqlx::Error::Database(d)) if d.is_foreign_key_violation() => {
            return Err(ApiError::not_found("thread not found"));
        }
        other => other?,
    };
    emit(
        &state,
        Event::CommentReplied { project_id: id, thread_id, comment_id, author_id: user.id, token_id: user.token_id() },
    );
    let row: CommentRow =
        sqlx::query_as(&format!("{SELECT_COMMENT} where c.id = $1")).bind(comment_id).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(comment_json(&row))))
}

/// The comment in this thread of this project, or 404.
async fn find_comment(
    tx: &mut PgConnection,
    project_id: Uuid,
    thread_id: Uuid,
    comment_id: Uuid,
) -> Result<CommentRow, ApiError> {
    // Locks the thread, so concurrent deletes in one thread are decided one after the other.
    let locked: Option<Uuid> =
        sqlx::query_scalar("select id from comment_threads where id = $1 and project_id = $2 for update")
            .bind(thread_id)
            .bind(project_id)
            .fetch_optional(&mut *tx)
            .await?;
    locked.ok_or_else(|| ApiError::not_found("thread not found"))?;
    sqlx::query_as(&format!("{SELECT_COMMENT} where c.id = $1 and c.thread_id = $2 and c.deleted_at is null"))
        .bind(comment_id)
        .bind(thread_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("comment not found"))
}

async fn edit(
    State(state): State<AppState>,
    P((id, thread_id, comment_id)): P<(Uuid, Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
    J(body): J<BodyOnly>,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let user = commenter(&access, user)?;
    let text = clean_body(&body.body)?;
    let mut tx = state.db.begin().await?;
    let comment = find_comment(&mut tx, id, thread_id, comment_id).await?;
    if comment.author_id != Some(user.id) {
        return Err(ApiError::Forbidden("only the author can edit a comment".into()));
    }
    sqlx::query("update comments set body = $2, edited_at = now(), author_token_id = $3 where id = $1")
        .bind(comment_id)
        .bind(text)
        .bind(user.token_id())
        .execute(&mut *tx)
        .await?;
    let row: CommentRow =
        sqlx::query_as(&format!("{SELECT_COMMENT} where c.id = $1")).bind(comment_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Comments });
    Ok(Json(comment_json(&row)))
}

async fn remove(
    State(state): State<AppState>,
    P((id, thread_id, comment_id)): P<(Uuid, Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<StatusCode, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let user = commenter(&access, user)?;
    let mut tx = state.db.begin().await?;
    let comment = find_comment(&mut tx, id, thread_id, comment_id).await?;
    if comment.author_id != Some(user.id) && access.role < Role::Editor {
        return Err(ApiError::Forbidden("only the author or an editor can delete a comment".into()));
    }
    sqlx::query("update comments set deleted_at = now() where id = $1").bind(comment_id).execute(&mut *tx).await?;
    // A thread without a live comment has nothing left to show: it goes away with its (soft-deleted) comments.
    let live: bool =
        sqlx::query_scalar("select exists (select 1 from comments where thread_id = $1 and deleted_at is null)")
            .bind(thread_id)
            .fetch_one(&mut *tx)
            .await?;
    if !live {
        sqlx::query("delete from comment_threads where id = $1").bind(thread_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    emit(&state, Event::ProjectChanged { project_id: id, what: Changed::Comments });
    Ok(StatusCode::NO_CONTENT)
}

/// Resolving and reopening: the thread's creator (as a commenter) or an editor.
async fn set_resolved(
    state: AppState,
    id: Uuid,
    thread_id: Uuid,
    user: Option<User>,
    token: Option<String>,
    resolve: bool,
) -> Result<Json<Value>, ApiError> {
    let access = project_access(&state.db, id, user.as_ref(), token.as_deref()).await?;
    let user = commenter(&access, user)?;
    let created_by: Option<Option<Uuid>> =
        sqlx::query_scalar("select created_by from comment_threads where id = $1 and project_id = $2")
            .bind(thread_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let created_by = created_by.ok_or_else(|| ApiError::not_found("thread not found"))?;
    if created_by != Some(user.id) && access.role < Role::Editor {
        return Err(ApiError::Forbidden("only the thread's creator or an editor can do this".into()));
    }
    let changed = sqlx::query(
        "update comment_threads set resolved_at = case when $2 then now() end, \
                resolved_by = case when $2 then $3::uuid end \
         where id = $1 and (resolved_at is null) = $2",
    )
    .bind(thread_id)
    .bind(resolve)
    .bind(user.id)
    .execute(&state.db)
    .await?
    .rows_affected();
    if changed == 1 {
        let event = if resolve {
            Event::ThreadResolved { project_id: id, thread_id, resolved_by: user.id, token_id: user.token_id() }
        } else {
            Event::ProjectChanged { project_id: id, what: Changed::Comments }
        };
        emit(&state, event);
    }
    Ok(Json(one_thread(&state.db, id, thread_id).await?))
}

async fn resolve(
    State(state): State<AppState>,
    P((id, thread_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    set_resolved(state, id, thread_id, user, token, true).await
}

async fn reopen(
    State(state): State<AppState>,
    P((id, thread_id)): P<(Uuid, Uuid)>,
    MaybeUser(user): MaybeUser,
    ShareToken(token): ShareToken,
) -> Result<Json<Value>, ApiError> {
    set_resolved(state, id, thread_id, user, token, false).await
}
