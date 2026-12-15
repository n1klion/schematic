//! `GET /api/ws`: the WebSocket that pushes notifications and change hints to a signed-in browser tab.
//!
//! Security: the browser sends the session cookie with a cross-site WebSocket handshake (nothing like
//! `SameSite=Lax` stops it for sockets on the same site), so the handshake must carry an `Origin` that matches the
//! `Host` (or `X-Forwarded-Host`), see [`origin_matches_host`]. A missing `Origin` is rejected too: browsers always
//! send one on WebSockets. Anonymous share-link visitors get no socket. The socket only ever sends, the server
//! ignores what the client writes, and the session is re-checked on every ping so a logout closes the socket.

use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, Uri};
use axum::response::Response;
use axum::routing::get;
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use uuid::Uuid;

use crate::AppState;
use crate::auth::{CurrentUser, bearer_token, origin_matches_host, session_alive, session_token};
use crate::error::ApiError;
use crate::notifications::{unread_count, unread_message};

const PING_EVERY: Duration = Duration::from_secs(30);
/// Clients only listen; anything bigger than a close frame or a pong is not for us.
const MAX_INCOMING: usize = 1024;

pub fn routes() -> Router<AppState> {
    Router::new().route("/ws", get(connect))
}

async fn connect(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    // Extracted after the Origin check below, so a cross-site caller learns nothing about the session.
    upgrade: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
    user: Result<CurrentUser, ApiError>,
) -> Result<Response, ApiError> {
    if bearer_token(&headers).is_some() {
        return Err(ApiError::Forbidden("API tokens cannot open the WebSocket".into()));
    }
    if !origin_matches_host(&headers, &uri) {
        return Err(ApiError::Forbidden("cross-origin requests are not allowed".into()));
    }
    let CurrentUser(user) = user?;
    let upgrade = upgrade.map_err(|e| ApiError::BadRequest(e.body_text()))?;
    let token = session_token(&headers);
    Ok(upgrade.max_message_size(MAX_INCOMING).on_upgrade(move |socket| run(socket, state, user.id, token)))
}

async fn run(mut socket: WebSocket, state: AppState, user_id: Uuid, token: Option<String>) {
    // Register before reading the count, so nothing that happens in between is missed.
    let mut conn = state.hub.register(user_id);
    serve(&mut socket, &state, user_id, token.as_deref(), &mut conn.rx).await;
    state.hub.unregister(user_id, conn.id);
    let _ = socket.send(Message::Close(None)).await;
}

async fn serve(
    socket: &mut WebSocket,
    state: &AppState,
    user_id: Uuid,
    token: Option<&str>,
    rx: &mut tokio::sync::mpsc::Receiver<crate::hub::Message>,
) {
    let Ok(count) = unread_count(&state.db, user_id).await else { return };
    if socket.send(Message::Text(unread_message(count).to_string().into())).await.is_err() {
        return;
    }
    let mut ping = interval_at(Instant::now() + PING_EVERY, PING_EVERY);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            queued = rx.recv() => match queued {
                Some(text) => {
                    if socket.send(Message::Text(text.to_string().into())).await.is_err() {
                        return;
                    }
                }
                // Dropped by the hub (too slow): closing makes the client reconnect and reload.
                None => return,
            },
            incoming = socket.recv() => match incoming {
                None | Some(Err(_) | Ok(Message::Close(_))) => return,
                Some(Ok(_)) => {}
            },
            _ = ping.tick() => {
                let alive = match token {
                    Some(t) => session_alive(&state.db, t).await.unwrap_or(true),
                    None => false,
                };
                if !alive || socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                    return;
                }
            }
        }
    }
}
