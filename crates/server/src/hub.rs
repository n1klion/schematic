//! The real-time hub: which signed-in users have a WebSocket open, and a way to push a message to them.
//!
//! This is in-memory state of ONE server process. With several server instances a message would only reach the
//! sockets connected to the instance that produced it; a multi-instance setup needs a shared bus in between
//! (Postgres `LISTEN` / `NOTIFY` is the obvious candidate: `emit` would `NOTIFY` and every instance would run
//! the delivery below). That is a known follow-up, not implemented.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::mpsc;
use uuid::Uuid;

/// Messages queued per connection before it counts as too slow and is dropped (the client then reconnects and
/// reloads what it shows).
const QUEUE: usize = 64;

/// One serialized JSON message, shared between all receivers.
pub type Message = Arc<str>;

type Senders = HashMap<Uuid, Vec<(u64, mpsc::Sender<Message>)>>;

#[derive(Default)]
struct Inner {
    next_id: AtomicU64,
    /// user id → open connections (one per browser tab), each with its own id for unregistering.
    users: Mutex<Senders>,
}

/// Cheap to clone; all clones share the connections.
#[derive(Clone, Default)]
pub struct Hub(Arc<Inner>);

/// A registered connection: read messages from `rx`; hand `id` back to [`Hub::unregister`] when done.
pub struct Connection {
    pub id: u64,
    pub rx: mpsc::Receiver<Message>,
}

impl Hub {
    pub fn new() -> Self {
        Self::default()
    }

    fn users(&self) -> std::sync::MutexGuard<'_, Senders> {
        self.0.users.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn register(&self, user_id: Uuid) -> Connection {
        let (tx, rx) = mpsc::channel(QUEUE);
        let id = self.0.next_id.fetch_add(1, Ordering::Relaxed);
        self.users().entry(user_id).or_default().push((id, tx));
        Connection { id, rx }
    }

    pub fn unregister(&self, user_id: Uuid, id: u64) {
        let mut users = self.users();
        if let Some(list) = users.get_mut(&user_id) {
            list.retain(|(i, _)| *i != id);
            if list.is_empty() {
                users.remove(&user_id);
            }
        }
    }

    /// Ids of the users that have at least one open connection.
    pub fn connected_users(&self) -> Vec<Uuid> {
        self.users().keys().copied().collect()
    }

    pub fn is_idle(&self) -> bool {
        self.users().is_empty()
    }

    /// Queues the message on every connection of the user. A connection whose queue is full or already closed
    /// is removed (its receiver then ends, which closes the socket).
    pub fn send(&self, user_id: Uuid, message: &Message) {
        let mut users = self.users();
        if let Some(list) = users.get_mut(&user_id) {
            list.retain(|(_, tx)| tx.try_send(message.clone()).is_ok());
            if list.is_empty() {
                users.remove(&user_id);
            }
        }
    }

    pub fn send_json(&self, user_id: Uuid, value: &serde_json::Value) {
        self.send(user_id, &Message::from(value.to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn delivers_to_every_connection_of_a_user_only() {
        let hub = Hub::new();
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());
        let mut a1 = hub.register(a);
        let mut a2 = hub.register(a);
        let mut b1 = hub.register(b);
        hub.send_json(a, &serde_json::json!({ "type": "unread", "count": 2 }));
        assert_eq!(&*a1.rx.recv().await.unwrap(), r#"{"count":2,"type":"unread"}"#);
        assert!(a2.rx.recv().await.is_some());
        assert!(b1.rx.try_recv().is_err());
        assert_eq!(hub.connected_users().len(), 2);
    }

    #[tokio::test]
    async fn unregister_forgets_the_user_and_slow_connections_are_dropped() {
        let hub = Hub::new();
        let u = Uuid::now_v7();
        let conn = hub.register(u);
        hub.unregister(u, conn.id);
        assert!(hub.is_idle());

        let mut slow = hub.register(u);
        for _ in 0..=QUEUE {
            hub.send_json(u, &serde_json::json!({}));
        }
        assert!(hub.is_idle(), "a full queue drops the connection");
        let mut n = 0;
        while slow.rx.recv().await.is_some() {
            n += 1;
        }
        assert_eq!(n, QUEUE);
    }
}
