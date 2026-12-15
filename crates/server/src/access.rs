//! Project roles and the single place where access to a project is decided.

use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::{User, token_hash};
use crate::error::ApiError;

/// Ordered: `Viewer < Commenter < Editor < Owner`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "project_role", rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Commenter,
    Editor,
    Owner,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

/// What the caller may do with a project.
pub struct Access {
    pub project: Project,
    pub role: Role,
}

impl Access {
    /// Fails with 403 unless the effective role is at least `needed`.
    pub fn require(&self, needed: Role) -> Result<(), ApiError> {
        if self.role >= needed {
            Ok(())
        } else {
            Err(ApiError::Forbidden(format!("this needs the {needed:?} role or higher").to_lowercase()))
        }
    }
}

fn no_access() -> ApiError {
    ApiError::not_found("project not found")
}

/// The role a valid share link of this project gives (none when revoked, expired or from another project).
pub async fn link_role(db: &PgPool, project_id: Uuid, token: &str) -> Result<Option<Role>, ApiError> {
    Ok(sqlx::query_scalar(
        "select role from share_links where project_id = $1 and token_hash = $2 \
         and revoked_at is null and (expires_at is null or expires_at > now())",
    )
    .bind(project_id)
    .bind(token_hash(token))
    .fetch_optional(db)
    .await?)
}

/// Decides the effective role: the higher of the membership role and the share-link role. A link gives an
/// anonymous caller at most `viewer`. Unknown, deleted and inaccessible projects are all the same 404.
///
/// A caller authenticated with an API token gets at most the role its scopes allow (`read` viewer, `comment`
/// commenter, `write` editor; never owner), only sees the projects the token is limited to, and share-link
/// tokens are ignored for it.
pub async fn project_access(
    db: &PgPool,
    project_id: Uuid,
    user: Option<&User>,
    share_token: Option<&str>,
) -> Result<Access, ApiError> {
    let via = user.and_then(|u| u.via.as_ref());
    if via.is_some_and(|t| !t.allows_project(project_id)) {
        return Err(no_access());
    }
    let share_token = share_token.filter(|_| via.is_none());
    let project: Project = sqlx::query_as(
        "select id, name, description, created_at, updated_at from projects where id = $1 and deleted_at is null",
    )
    .bind(project_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(no_access)?;

    let member: Option<Role> = match user {
        Some(u) => {
            sqlx::query_scalar("select role from project_members where project_id = $1 and user_id = $2")
                .bind(project_id)
                .bind(u.id)
                .fetch_optional(db)
                .await?
        }
        None => None,
    };
    let linked = match share_token {
        Some(token) => {
            link_role(db, project_id, token).await?.map(|r| if user.is_none() { r.min(Role::Viewer) } else { r })
        }
        None => None,
    };
    let mut role = member.max(linked).ok_or_else(no_access)?;
    if let Some(token) = via {
        role = role.min(token.cap());
    }
    Ok(Access { project, role })
}
