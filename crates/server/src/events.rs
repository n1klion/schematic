//! The single hook other features attach to: every event worth telling someone about is emitted through [`emit`].
//!
//! An event turns into (1) stored notifications for the people who should see it, pushed to their open sockets
//! (the `notification` and `unread` messages), and (2) a content-free `project_changed` message to the connected
//! members of the project, so that other viewers refresh. See `docs/api.md` for the message formats.

use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::notifications::{select, unread_counts, unread_message};

/// What changed in a project, as announced by `project_changed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Changed {
    Comments,
    Revision,
    Files,
    Proposals,
}

impl Changed {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Comments => "comments",
            Self::Revision => "revision",
            Self::Files => "files",
            Self::Proposals => "proposals",
        }
    }
}

#[derive(Clone, Debug)]
pub enum Event {
    /// A new thread (its first comment) was posted.
    ThreadCreated {
        project_id: Uuid,
        thread_id: Uuid,
        comment_id: Uuid,
        author_id: Uuid,
        token_id: Option<Uuid>,
    },
    /// A reply was posted to an existing thread.
    CommentReplied {
        project_id: Uuid,
        thread_id: Uuid,
        comment_id: Uuid,
        author_id: Uuid,
        token_id: Option<Uuid>,
    },
    ThreadResolved {
        project_id: Uuid,
        thread_id: Uuid,
        resolved_by: Uuid,
        token_id: Option<Uuid>,
    },
    RevisionPublished {
        project_id: Uuid,
        revision_id: Uuid,
        number: i32,
        author_id: Option<Uuid>,
        token_id: Option<Uuid>,
    },
    /// A proposal was submitted: owners and editors are told.
    ProposalCreated {
        project_id: Uuid,
        number: i32,
        author_id: Uuid,
        token_id: Option<Uuid>,
    },
    /// A proposal was applied: its author is told.
    ProposalApplied {
        project_id: Uuid,
        number: i32,
        actor_id: Uuid,
        token_id: Option<Uuid>,
    },
    /// A proposal was rejected: its author is told.
    ProposalRejected {
        project_id: Uuid,
        number: i32,
        actor_id: Uuid,
        token_id: Option<Uuid>,
    },
    /// Something changed that makes other viewers of the project refresh; nobody is notified.
    ProjectChanged {
        project_id: Uuid,
        what: Changed,
    },
}

/// Reports an event without making the caller wait or fail: the work runs in a background task and errors are
/// only logged.
pub fn emit(state: &AppState, event: Event) {
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(err) = process(&state, &event).await {
            tracing::error!(?event, "handling an event failed: {err:#}");
        }
    });
}

/// Longest excerpt stored with a notification, in characters.
const EXCERPT_CHARS: usize = 140;

/// Single-line shortened text for the notification list.
pub fn excerpt(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= EXCERPT_CHARS {
        return flat;
    }
    let mut short: String = flat.chars().take(EXCERPT_CHARS - 1).collect();
    short.truncate(short.trim_end().len());
    short.push('…');
    short
}

/// The fan-out itself; [`emit`] runs it in the background (tests call it directly).
pub async fn process(state: &AppState, event: &Event) -> anyhow::Result<()> {
    match *event {
        Event::ThreadCreated { project_id, thread_id, comment_id, author_id, token_id } => {
            let recipients = sqlx::query_scalar(
                "select user_id from project_members \
                 where project_id = $1 and role in ('editor', 'owner') and user_id <> $2",
            )
            .bind(project_id)
            .bind(author_id)
            .fetch_all(&state.db)
            .await?;
            let text = comment_text(state, comment_id).await?;
            let row = Row::new("thread_created", project_id, author_id, token_id, &text).thread(thread_id, comment_id);
            notify(state, recipients, row).await?;
            changed(state, project_id, Changed::Comments).await
        }
        Event::CommentReplied { project_id, thread_id, comment_id, author_id, token_id } => {
            let recipients = participants(state, project_id, thread_id, author_id).await?;
            let text = comment_text(state, comment_id).await?;
            let row = Row::new("reply", project_id, author_id, token_id, &text).thread(thread_id, comment_id);
            notify(state, recipients, row).await?;
            changed(state, project_id, Changed::Comments).await
        }
        Event::ThreadResolved { project_id, thread_id, resolved_by, token_id } => {
            let recipients = participants(state, project_id, thread_id, resolved_by).await?;
            let first: Option<String> = sqlx::query_scalar(
                "select body from comments where thread_id = $1 and deleted_at is null order by created_at, id limit 1",
            )
            .bind(thread_id)
            .fetch_optional(&state.db)
            .await?;
            let mut row = Row::new("thread_resolved", project_id, resolved_by, token_id, &first.unwrap_or_default());
            row.thread_id = Some(thread_id);
            notify(state, recipients, row).await?;
            changed(state, project_id, Changed::Comments).await
        }
        Event::RevisionPublished { project_id, revision_id, number, author_id, token_id } => {
            let recipients = sqlx::query_scalar(
                "select user_id from project_members where project_id = $1 and user_id is distinct from $2",
            )
            .bind(project_id)
            .bind(author_id)
            .fetch_all(&state.db)
            .await?;
            let message: Option<String> = sqlx::query_scalar("select message from revisions where id = $1")
                .bind(revision_id)
                .fetch_optional(&state.db)
                .await?;
            let mut row =
                Row::new("revision_published", project_id, Uuid::nil(), token_id, &message.unwrap_or_default());
            row.actor_id = author_id;
            row.revision_number = Some(number);
            notify(state, recipients, row).await?;
            changed(state, project_id, Changed::Revision).await
        }
        Event::ProposalCreated { project_id, number, author_id, token_id } => {
            let recipients = sqlx::query_scalar(
                "select user_id from project_members \
                 where project_id = $1 and role in ('editor', 'owner') and user_id <> $2",
            )
            .bind(project_id)
            .bind(author_id)
            .fetch_all(&state.db)
            .await?;
            proposal_notice(state, "proposal_created", project_id, number, author_id, token_id, Some(recipients)).await
        }
        Event::ProposalApplied { project_id, number, actor_id, token_id } => {
            proposal_notice(state, "proposal_applied", project_id, number, actor_id, token_id, None).await
        }
        Event::ProposalRejected { project_id, number, actor_id, token_id } => {
            proposal_notice(state, "proposal_rejected", project_id, number, actor_id, token_id, None).await
        }
        Event::ProjectChanged { project_id, what } => changed(state, project_id, what).await,
    }
}

/// Notifies about a proposal (the excerpt is its title): the given recipients, or, with `None`, the proposal's
/// author unless that is the actor. Then tells the connected members that the proposals changed.
async fn proposal_notice(
    state: &AppState,
    kind: &'static str,
    project_id: Uuid,
    number: i32,
    actor: Uuid,
    token_id: Option<Uuid>,
    recipients: Option<Vec<Uuid>>,
) -> anyhow::Result<()> {
    let found: Option<(String, Option<Uuid>)> =
        sqlx::query_as("select title, created_by from proposals where project_id = $1 and number = $2")
            .bind(project_id)
            .bind(number)
            .fetch_optional(&state.db)
            .await?;
    if let Some((title, author)) = found {
        let recipients = recipients.unwrap_or_else(|| author.filter(|a| *a != actor).into_iter().collect());
        let mut row = Row::new(kind, project_id, actor, token_id, &title);
        row.proposal_number = Some(number);
        notify(state, recipients, row).await?;
    }
    changed(state, project_id, Changed::Proposals).await
}

/// The thread's creator and everyone who commented in it, as far as they are members of the project and not
/// the actor.
async fn participants(state: &AppState, project_id: Uuid, thread_id: Uuid, actor: Uuid) -> anyhow::Result<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select m.user_id from project_members m \
         where m.project_id = $1 and m.user_id <> $3 and m.user_id in ( \
             select created_by from comment_threads where id = $2 \
             union select author_id from comments where thread_id = $2)",
    )
    .bind(project_id)
    .bind(thread_id)
    .bind(actor)
    .fetch_all(&state.db)
    .await?)
}

async fn comment_text(state: &AppState, comment_id: Uuid) -> anyhow::Result<String> {
    let body: Option<String> = sqlx::query_scalar("select body from comments where id = $1 and deleted_at is null")
        .bind(comment_id)
        .fetch_optional(&state.db)
        .await?;
    Ok(body.unwrap_or_default())
}

/// A notification to create for every recipient.
struct Row {
    kind: &'static str,
    project_id: Uuid,
    thread_id: Option<Uuid>,
    comment_id: Option<Uuid>,
    revision_number: Option<i32>,
    proposal_number: Option<i32>,
    actor_id: Option<Uuid>,
    actor_token_id: Option<Uuid>,
    excerpt: String,
}

impl Row {
    fn new(kind: &'static str, project_id: Uuid, actor: Uuid, token_id: Option<Uuid>, text: &str) -> Self {
        Self {
            kind,
            project_id,
            thread_id: None,
            comment_id: None,
            revision_number: None,
            proposal_number: None,
            actor_id: Some(actor),
            actor_token_id: token_id,
            excerpt: excerpt(text),
        }
    }

    fn thread(mut self, thread_id: Uuid, comment_id: Uuid) -> Self {
        self.thread_id = Some(thread_id);
        self.comment_id = Some(comment_id);
        self
    }
}

/// Stores one notification per recipient (a single `insert ... select`) and pushes it, with the new unread
/// count, to the recipients that are connected.
async fn notify(state: &AppState, mut recipients: Vec<Uuid>, row: Row) -> anyhow::Result<()> {
    recipients.sort();
    recipients.dedup();
    if recipients.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = recipients.iter().map(|_| Uuid::now_v7()).collect();
    sqlx::query(
        "insert into notifications \
            (id, user_id, kind, project_id, thread_id, comment_id, revision_number, actor_id, actor_token_id, excerpt, \
             proposal_number) \
         select t.id, t.user_id, $3, $4, $5, $6, $7, $8, $9, $10, $11 from unnest($1::uuid[], $2::uuid[]) as t(id, user_id)",
    )
    .bind(&ids)
    .bind(&recipients)
    .bind(row.kind)
    .bind(row.project_id)
    .bind(row.thread_id)
    .bind(row.comment_id)
    .bind(row.revision_number)
    .bind(row.actor_id)
    .bind(row.actor_token_id)
    .bind(&row.excerpt)
    .bind(row.proposal_number)
    .execute(&state.db)
    .await?;

    let connected = state.hub.connected_users();
    recipients.retain(|u| connected.contains(u));
    if recipients.is_empty() {
        return Ok(());
    }
    let items: Vec<crate::notifications::Item> =
        sqlx::query_as(&format!("{} where n.id = any($1)", select())).bind(&ids).fetch_all(&state.db).await?;
    for item in &items {
        state.hub.send_json(item.user_id, &json!({ "type": "notification", "notification": item.to_json() }));
    }
    let counts = unread_counts(&state.db, &recipients).await?;
    for user in recipients {
        state.hub.send_json(user, &unread_message(counts.get(&user).copied().unwrap_or(0)));
    }
    Ok(())
}

/// Tells the connected members of the project (all their tabs, the actor's included) that something changed.
async fn changed(state: &AppState, project_id: Uuid, what: Changed) -> anyhow::Result<()> {
    let connected = state.hub.connected_users();
    if connected.is_empty() {
        return Ok(());
    }
    let members: Vec<Uuid> =
        sqlx::query_scalar("select user_id from project_members where project_id = $1 and user_id = any($2)")
            .bind(project_id)
            .bind(&connected)
            .fetch_all(&state.db)
            .await?;
    let message = json!({ "type": "project_changed", "project_id": project_id, "what": what.as_str() });
    for user in members {
        state.hub.send_json(user, &message);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::excerpt;

    #[test]
    fn excerpt_is_one_line_and_bounded() {
        assert_eq!(excerpt("  a \n\n b\tc "), "a b c");
        let long = "word ".repeat(100);
        let e = excerpt(&long);
        assert_eq!(e.chars().count(), 140);
        assert!(e.ends_with('…'));
        assert_eq!(excerpt(&"x".repeat(140)), "x".repeat(140));
    }
}
