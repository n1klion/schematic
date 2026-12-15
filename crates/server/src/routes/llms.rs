//! Documentation for LLM agents: `/llms.txt`, `/llms-full.txt` and the raw Markdown sources under `/docs`.
//! They live outside `/api`, so they are not in `ROUTES` or the OpenAPI document; `DOC_ROUTES` lists them.

use axum::Router;
use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::get;

use crate::AppState;

const LLMS_TXT: &str = include_str!("llms.txt");
const LLMS_FULL: &str = include_str!("../../../../docs/llms-full.md");
const LANGUAGE: &str = include_str!("../../../../spec/language.md");
const WRITING_SCHEMAS: &str = include_str!("../../../../docs/writing-schemas.md");
const API_GUIDE: &str = include_str!("../../../../docs/api.md");

/// Every path served by this module, with its content type. Tests check each one, and that `/llms.txt` links to all.
pub const DOC_ROUTES: &[(&str, &str)] = &[
    ("/llms.txt", "text/plain; charset=utf-8"),
    ("/llms-full.txt", "text/plain; charset=utf-8"),
    ("/docs/language.md", "text/markdown; charset=utf-8"),
    ("/docs/writing-schemas.md", "text/markdown; charset=utf-8"),
    ("/docs/api.md", "text/markdown; charset=utf-8"),
];

async fn text(body: &'static str, content_type: &'static str) -> impl IntoResponse {
    ([(header::CONTENT_TYPE, content_type)], body)
}

pub fn routes() -> Router<AppState> {
    const TEXT: &str = "text/plain; charset=utf-8";
    const MD: &str = "text/markdown; charset=utf-8";
    Router::new()
        .route("/llms.txt", get(|| text(LLMS_TXT, TEXT)))
        .route("/llms-full.txt", get(|| text(LLMS_FULL, TEXT)))
        .route("/docs/language.md", get(|| text(LANGUAGE, MD)))
        // `writing-schemas.md` links the spec as `../spec/language.md` (its path in the repository).
        .route("/spec/language.md", get(|| text(LANGUAGE, MD)))
        .route("/docs/writing-schemas.md", get(|| text(WRITING_SCHEMAS, MD)))
        .route("/docs/api.md", get(|| text(API_GUIDE, MD)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ROUTES;

    /// API routes an agent cannot use (they need a browser session) or that are not part of its work.
    /// Everything else in `ROUTES` must be described in `docs/llms-full.md`, so the document cannot drift.
    const NOT_FOR_AGENTS: &[&str] = &[
        "/api/auth/signup",
        "/api/auth/login",
        "/api/auth/logout",
        "/api/health",
        "/api/version",
        "/api/docs",
        "/api/ws",
        "/api/projects/{id}/members",
        "/api/projects/{id}/members/{user_id}",
        "/api/projects/{id}/share-links",
        "/api/projects/{id}/share-links/{link_id}",
        "/api/share/{token}",
        "/api/share/{token}/join",
        "/api/notifications/read",
        "/api/tokens",
        "/api/tokens/{id}",
    ];

    #[test]
    fn llms_full_describes_every_agent_route() {
        let missing: Vec<String> = ROUTES
            .iter()
            .filter(|(_, path)| !NOT_FOR_AGENTS.contains(path))
            .map(|(method, path)| format!("{} {path}", method.to_uppercase()))
            .filter(|route| !LLMS_FULL.contains(route.as_str()))
            .collect();
        assert!(missing.is_empty(), "docs/llms-full.md does not mention: {missing:?}");
    }

    #[test]
    fn exclusions_are_real_routes() {
        for path in NOT_FOR_AGENTS {
            assert!(ROUTES.iter().any(|(_, p)| p == path), "{path} is not in ROUTES");
        }
    }

    #[test]
    fn llms_txt_links_every_doc() {
        for (path, _) in DOC_ROUTES.iter().filter(|(p, _)| *p != "/llms.txt") {
            assert!(LLMS_TXT.contains(&format!("]({path})")), "/llms.txt does not link {path}");
        }
        assert!(LLMS_TXT.contains("](/api/openapi.json)"));
        assert!(LLMS_TXT.starts_with("# Schematic\n\n> "));
    }
}
