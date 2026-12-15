//! The single hook other features (notifications, activity feeds) attach to: every event worth telling someone
//! about is emitted through [`emit`]. For now it only logs; storage and fan-out come with the notifications.

use uuid::Uuid;

use crate::AppState;

#[derive(Clone, Debug)]
pub enum Event {
    /// A new thread (its first comment) or a reply was posted.
    CommentCreated {
        project_id: Uuid,
        thread_id: Uuid,
        comment_id: Uuid,
        author_id: Uuid,
    },
    ThreadResolved {
        project_id: Uuid,
        thread_id: Uuid,
        resolved_by: Uuid,
    },
    RevisionPublished {
        project_id: Uuid,
        revision_id: Uuid,
        number: i32,
        author_id: Option<Uuid>,
    },
}

/// Reports an event. Never fails the request that caused it.
pub async fn emit(_state: &AppState, event: Event) {
    tracing::info!(?event, "event");
}
