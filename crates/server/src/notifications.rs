//! Notification rows: the list item shape shared by the REST API and the WebSocket, and the queries around it.

use std::collections::HashMap;

use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

/// A user sees the notifications of the projects they are still a member of (and that are not deleted).
const VISIBLE: &str = "from notifications n \
     join projects p on p.id = n.project_id and p.deleted_at is null \
     join project_members m on m.project_id = n.project_id and m.user_id = n.user_id \
     left join users a on a.id = n.actor_id \
     left join api_tokens k on k.id = n.actor_token_id \
     left join comment_threads t on t.id = n.thread_id";

/// The select of full items; callers append their own `where` / `order by`.
pub fn select() -> String {
    format!(
        "select n.id, n.user_id, n.kind, n.project_id, p.name as project_name, n.thread_id, n.comment_id, \
         n.revision_number, n.proposal_number, n.actor_id, a.name as actor_name, n.actor_token_id, k.name as agent_name, n.excerpt, n.created_at, n.read_at, \
         t.table_id as anchor_table, t.column_name as anchor_column {VISIBLE}"
    )
}

#[derive(sqlx::FromRow)]
pub struct Item {
    pub id: Uuid,
    pub user_id: Uuid,
    pub kind: String,
    pub project_id: Uuid,
    pub project_name: String,
    pub thread_id: Option<Uuid>,
    pub comment_id: Option<Uuid>,
    pub revision_number: Option<i32>,
    pub proposal_number: Option<i32>,
    pub actor_id: Option<Uuid>,
    pub actor_name: Option<String>,
    pub actor_token_id: Option<Uuid>,
    pub agent_name: Option<String>,
    pub excerpt: String,
    pub created_at: OffsetDateTime,
    pub read_at: Option<OffsetDateTime>,
    pub anchor_table: Option<String>,
    pub anchor_column: Option<String>,
}

fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

impl Item {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "kind": self.kind,
            "project": { "id": self.project_id, "name": self.project_name },
            "thread_id": self.thread_id,
            "comment_id": self.comment_id,
            "revision_number": self.revision_number,
            "proposal_number": self.proposal_number,
            "actor": self.actor_id.map(|id| json!({ "id": id, "name": self.actor_name })),
            "agent": crate::auth::agent_json(self.actor_token_id, self.agent_name.clone()),
            // The thread's current anchor (follows renames), so that the UI can say "commented on d.users.mail".
            "anchor": self.anchor_table.as_ref().map(|t| json!({ "table": t, "column": self.anchor_column })),
            "excerpt": self.excerpt,
            "created_at": rfc3339(self.created_at),
            "read_at": self.read_at.map(rfc3339),
        })
    }
}

/// Unread counts of the given users (users without unread notifications are absent from the map).
pub async fn unread_counts(db: &PgPool, user_ids: &[Uuid]) -> Result<HashMap<Uuid, i64>, sqlx::Error> {
    let rows: Vec<(Uuid, i64)> = sqlx::query_as(&format!(
        "select n.user_id, count(*) {VISIBLE} where n.user_id = any($1) and n.read_at is null group by n.user_id"
    ))
    .bind(user_ids)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

pub async fn unread_count(db: &PgPool, user_id: Uuid) -> Result<i64, sqlx::Error> {
    Ok(unread_counts(db, &[user_id]).await?.get(&user_id).copied().unwrap_or(0))
}

/// Unread count limited to some projects (`None` = all), for API tokens that are limited to projects.
pub async fn unread_count_in(db: &PgPool, user_id: Uuid, projects: Option<&[Uuid]>) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "select count(*) {VISIBLE} where n.user_id = $1 and n.read_at is null \
         and ($2::uuid[] is null or n.project_id = any($2))"
    ))
    .bind(user_id)
    .bind(projects)
    .fetch_one(db)
    .await
}

/// The `unread` WebSocket message.
pub fn unread_message(count: i64) -> Value {
    json!({ "type": "unread", "count": count })
}
