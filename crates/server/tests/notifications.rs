//! Notifications: recipients per event kind, the inbox API and the WebSocket (need Postgres).

mod common;

use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use futures_util::StreamExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const V1: &str = "postgres d { table users { id int [pk]\n mail text }\n table orders { id int [pk] } }";

struct Person {
    cookie: String,
    id: String,
    email: String,
}

struct Ctx {
    app: Router,
    _dir: tempfile::TempDir,
    pid: String,
    file: String,
    /// Owner.
    ann: Person,
    /// Commenter.
    bob: Person,
    /// Editor.
    cy: Person,
    /// Viewer.
    dee: Person,
    /// Not a member.
    eve: Person,
}

async fn call(app: &Router, method: &str, uri: &str, who: Option<&str>, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(c) = who {
        req = req.header(header::COOKIE, c);
    }
    let body = match body {
        Some(b) => {
            req = req.header(header::CONTENT_TYPE, "application/json");
            Body::from(b.to_string())
        }
        None => Body::empty(),
    };
    let (status, _, text) = send(app, req.body(body).unwrap()).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn signup(app: &Router, name: &str) -> Person {
    let email = format!("{name}@x.io");
    let req = Request::post("/api/auth/signup")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "email": email, "name": name, "password": "correct horse" }).to_string()))
        .unwrap();
    let (status, headers, body) = send(app, req).await;
    assert_eq!(status, StatusCode::CREATED);
    let cookie = headers[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_owned();
    let id = serde_json::from_str::<Value>(&body).unwrap()["user"]["id"].as_str().unwrap().to_owned();
    Person { cookie, id, email }
}

impl Ctx {
    async fn new(db: PgPool) -> Self {
        let (app, dir) = test_app(db);
        let ann = signup(&app, "ann").await;
        let bob = signup(&app, "bob").await;
        let cy = signup(&app, "cy").await;
        let dee = signup(&app, "dee").await;
        let eve = signup(&app, "eve").await;
        let (_, p) = call(&app, "POST", "/api/projects", Some(&ann.cookie), Some(json!({ "name": "Shop" }))).await;
        let pid = p["id"].as_str().unwrap().to_owned();
        for (who, role) in [(&bob, "commenter"), (&cy, "editor"), (&dee, "viewer")] {
            let body = json!({ "email": who.email, "role": role });
            let url = format!("/api/projects/{pid}/members");
            assert_eq!(call(&app, "POST", &url, Some(&ann.cookie), Some(body)).await.0, StatusCode::CREATED);
        }
        let (_, files) = call(&app, "GET", &format!("/api/projects/{pid}/files"), Some(&ann.cookie), None).await;
        let file = files[0]["id"].as_str().unwrap().to_owned();
        let c = Ctx { app, _dir: dir, pid, file, ann, bob, cy, dee, eve };
        let (_, f) = c.req(&c.ann, "GET", &format!("/files/{}", c.file), None).await;
        let body = json!({ "text": V1, "base_version": f["version"] });
        assert_eq!(c.req(&c.ann, "PUT", &format!("/files/{}", c.file), Some(body)).await.0, StatusCode::OK);
        c
    }

    async fn req(&self, who: &Person, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, &format!("/api/projects/{}{path}", self.pid), Some(&who.cookie), body).await
    }

    async fn api(&self, who: &Person, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, path, Some(&who.cookie), body).await
    }

    async fn thread(&self, who: &Person, body: &str) -> Value {
        let b = json!({ "file_id": self.file, "table": "d.users", "column": "mail", "body": body });
        let (status, t) = self.req(who, "POST", "/comments", Some(b)).await;
        assert_eq!(status, StatusCode::CREATED, "{t}");
        t
    }

    async fn reply(&self, who: &Person, thread: &Value, body: &str) -> Value {
        let (status, c) = self
            .req(
                who,
                "POST",
                &format!("/comments/{}/replies", thread["id"].as_str().unwrap()),
                Some(json!({ "body": body })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{c}");
        c
    }

    async fn list(&self, who: &Person, query: &str) -> Vec<Value> {
        let (status, l) = self.api(who, "GET", &format!("/api/notifications{query}"), None).await;
        assert_eq!(status, StatusCode::OK, "{l}");
        l.as_array().unwrap().clone()
    }

    /// Emission runs in a background task: waits until the user has at least `n` notifications.
    async fn wait_for(&self, who: &Person, n: usize) -> Vec<Value> {
        for _ in 0..100 {
            let l = self.list(who, "?limit=100").await;
            if l.len() >= n {
                return l;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("expected {n} notifications");
    }

    async fn unread(&self, who: &Person) -> i64 {
        let (status, v) = self.api(who, "GET", "/api/notifications/unread_count", None).await;
        assert_eq!(status, StatusCode::OK);
        v["count"].as_i64().unwrap()
    }

    /// Gives a negative check (nobody else is notified) the time the background task needs.
    async fn settle(&self) {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn kinds(items: &[Value]) -> Vec<&str> {
    items.iter().map(|n| n["kind"].as_str().unwrap()).collect()
}

#[sqlx::test(migrations = "./migrations")]
async fn new_thread_goes_to_owners_and_editors_only(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "  Why is   this\nnullable?  ").await;
    let ann = c.wait_for(&c.ann, 1).await;
    let cy = c.wait_for(&c.cy, 1).await;
    c.settle().await;
    for who in [&c.bob, &c.dee, &c.eve] {
        assert!(c.list(who, "").await.is_empty());
    }
    assert_eq!(ann.len(), 1);
    let n = &ann[0];
    assert_eq!(n["kind"], "thread_created");
    assert_eq!(n["project"], json!({ "id": c.pid, "name": "Shop" }));
    assert_eq!(n["thread_id"], t["id"]);
    assert_eq!(n["comment_id"], t["comments"][0]["id"]);
    assert_eq!(n["revision_number"], Value::Null);
    assert_eq!(n["anchor"], json!({ "table": "d.users", "column": "mail" }));
    assert_eq!(n["actor"], json!({ "id": c.bob.id, "name": "bob" }));
    assert_eq!(n["excerpt"], "Why is this nullable?");
    assert_eq!(n["read_at"], Value::Null);
    assert_eq!(kinds(&cy), ["thread_created"]);
    assert_eq!(c.unread(&c.ann).await, 1);
    assert_eq!(c.unread(&c.bob).await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn replies_and_resolves_go_to_thread_participants(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "first").await;
    c.wait_for(&c.cy, 1).await;

    // cy replies: only bob (the creator) takes part so far; ann was only told about the new thread.
    c.reply(&c.cy, &t, "answer").await;
    let bob = c.wait_for(&c.bob, 1).await;
    c.settle().await;
    assert_eq!(kinds(&bob), ["reply"]);
    assert_eq!(bob[0]["excerpt"], "answer");
    assert_eq!(bob[0]["actor"]["name"], "cy");
    assert_eq!(kinds(&c.list(&c.ann, "").await), ["thread_created"]);
    assert_eq!(kinds(&c.list(&c.cy, "").await), ["thread_created"]);

    // ann replies: bob and cy are told, ann is not.
    c.reply(&c.ann, &t, "me too").await;
    assert_eq!(c.wait_for(&c.bob, 2).await.len(), 2);
    assert_eq!(c.wait_for(&c.cy, 2).await.len(), 2);
    c.settle().await;
    assert_eq!(c.list(&c.ann, "").await.len(), 1);
    assert!(c.list(&c.dee, "").await.is_empty());
    assert!(c.list(&c.eve, "").await.is_empty());

    // The resolver is excluded; the thread's first comment is the excerpt.
    let (status, _) = c.req(&c.ann, "POST", &format!("/comments/{}/resolve", t["id"].as_str().unwrap()), None).await;
    assert_eq!(status, StatusCode::OK);
    let bob = c.wait_for(&c.bob, 3).await;
    assert_eq!(bob[0]["kind"], "thread_resolved");
    assert_eq!(bob[0]["excerpt"], "first");
    assert_eq!(c.wait_for(&c.cy, 3).await[0]["kind"], "thread_resolved");
    c.settle().await;
    assert_eq!(c.list(&c.ann, "").await.len(), 1);

    // Resolving again, or reopening, notifies nobody.
    c.req(&c.ann, "POST", &format!("/comments/{}/resolve", t["id"].as_str().unwrap()), None).await;
    c.req(&c.ann, "POST", &format!("/comments/{}/reopen", t["id"].as_str().unwrap()), None).await;
    c.settle().await;
    assert_eq!(c.list(&c.bob, "").await.len(), 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn participants_who_left_the_project_are_not_notified(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "first").await;
    c.reply(&c.cy, &t, "answer").await;
    c.wait_for(&c.bob, 1).await;
    let (status, _) = c.req(&c.ann, "DELETE", &format!("/members/{}", c.cy.id), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    c.reply(&c.bob, &t, "again").await;
    c.settle().await;
    // cy took part but is no member any more; ann never took part.
    assert!(c.list(&c.cy, "").await.is_empty());
    assert_eq!(c.list(&c.ann, "").await.len(), 1);
    assert_eq!(c.list(&c.bob, "").await.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn publishing_notifies_all_other_members(db: PgPool) {
    let c = Ctx::new(db).await;
    let (status, r) = c.req(&c.cy, "POST", "/revisions", Some(json!({ "message": "Add\norders" }))).await;
    assert_eq!(status, StatusCode::CREATED, "{r}");
    for who in [&c.ann, &c.bob, &c.dee] {
        let l = c.wait_for(who, 1).await;
        assert_eq!(l.len(), 1);
        assert_eq!(l[0]["kind"], "revision_published");
        assert_eq!(l[0]["revision_number"], r["number"]);
        assert_eq!(l[0]["thread_id"], Value::Null);
        assert_eq!(l[0]["anchor"], Value::Null);
        assert_eq!(l[0]["excerpt"], "Add orders");
        assert_eq!(l[0]["actor"]["name"], "cy");
    }
    c.settle().await;
    assert!(c.list(&c.cy, "").await.is_empty());
    assert!(c.list(&c.eve, "").await.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn list_unread_read_and_pagination(db: PgPool) {
    let c = Ctx::new(db).await;
    // Notifications are written asynchronously: wait for each one so their order is the creation order.
    for i in 1..=5 {
        c.thread(&c.cy, &format!("thread {i}")).await;
        c.wait_for(&c.ann, i).await;
    }
    let all = c.wait_for(&c.ann, 5).await;
    assert_eq!(c.unread(&c.ann).await, 5);
    let excerpts: Vec<_> = all.iter().map(|n| n["excerpt"].as_str().unwrap()).collect();
    assert_eq!(excerpts, ["thread 5", "thread 4", "thread 3", "thread 2", "thread 1"], "newest first");
    assert_eq!(c.list(&c.ann, "").await.len(), 5, "default limit is 30");

    // Pages by id.
    let page1 = c.list(&c.ann, "?limit=2").await;
    let page2 = c.list(&c.ann, &format!("?limit=2&before={}", page1[1]["id"].as_str().unwrap())).await;
    let page3 = c.list(&c.ann, &format!("?limit=2&before={}", page2[1]["id"].as_str().unwrap())).await;
    let paged: Vec<_> = [page1, page2, page3].concat().iter().map(|n| n["id"].clone()).collect();
    assert_eq!(paged, all.iter().map(|n| n["id"].clone()).collect::<Vec<_>>());
    // By timestamp.
    let at = all[1]["created_at"].as_str().unwrap().replace('+', "%2B");
    let older = c.list(&c.ann, &format!("?before={at}")).await;
    assert!(older.len() <= 3 && older.iter().all(|n| n["created_at"].as_str() <= all[1]["created_at"].as_str()));

    // Mark two by id; somebody else's ids and unknown ids change nothing.
    let ids = [all[0]["id"].clone(), all[3]["id"].clone()];
    let (status, _) = c.api(&c.bob, "POST", "/api/notifications/read", Some(json!({ "ids": ids }))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(c.unread(&c.ann).await, 5);
    let (status, _) = c.api(&c.ann, "POST", "/api/notifications/read", Some(json!({ "ids": ids }))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(c.unread(&c.ann).await, 3);
    let unread = c.list(&c.ann, "?unread_only=true").await;
    assert_eq!(unread.len(), 3);
    assert!(unread.iter().all(|n| n["read_at"].is_null()));
    let read = c.list(&c.ann, "").await.into_iter().filter(|n| !n["read_at"].is_null()).count();
    assert_eq!(read, 2);

    // Read all, restricted to another project first (no effect), then the real one.
    let other = "019e0000-0000-7000-8000-000000000000";
    c.api(&c.ann, "POST", "/api/notifications/read", Some(json!({ "all": true, "project_id": other }))).await;
    assert_eq!(c.unread(&c.ann).await, 3);
    let (status, _) =
        c.api(&c.ann, "POST", "/api/notifications/read", Some(json!({ "all": true, "project_id": c.pid }))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(c.unread(&c.ann).await, 0);
    assert!(c.list(&c.ann, "?unread_only=true").await.is_empty());
    assert_eq!(c.list(&c.ann, "").await.len(), 5, "read ones stay in the list");
}

#[sqlx::test(migrations = "./migrations")]
async fn validation_and_authentication(db: PgPool) {
    let c = Ctx::new(db).await;
    for q in
        ["?limit=0", "?limit=101", "?before=nope", "?before=019e0000-0000-7000-8000-000000000000", "?unread_only=maybe"]
    {
        assert_eq!(
            c.api(&c.ann, "GET", &format!("/api/notifications{q}"), None).await.0,
            StatusCode::BAD_REQUEST,
            "{q}"
        );
    }
    assert_eq!(c.list(&c.ann, "?limit=100").await.len(), 0);
    for body in [json!({}), json!({ "ids": [], "all": true }), json!({ "all": false })] {
        let (status, _) = c.api(&c.ann, "POST", "/api/notifications/read", Some(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
    for (m, p) in
        [("GET", "/api/notifications"), ("GET", "/api/notifications/unread_count"), ("POST", "/api/notifications/read")]
    {
        let body = (m == "POST").then(|| json!({ "all": true }));
        assert_eq!(call(&c.app, m, p, None, body).await.0, StatusCode::UNAUTHORIZED, "{p}");
    }
}

// ---- WebSocket ----

struct Server {
    addr: std::net::SocketAddr,
}

async fn serve(app: &Router) -> Server {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = app.clone();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Server { addr }
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

impl Server {
    async fn connect(&self, cookie: Option<&str>, origin: Option<&str>) -> Result<Socket, WsError> {
        let mut req = format!("ws://{}/api/ws", self.addr).into_client_request().unwrap();
        if let Some(c) = cookie {
            req.headers_mut().insert(header::COOKIE, c.parse().unwrap());
        }
        if let Some(o) = origin {
            req.headers_mut().insert(header::ORIGIN, o.parse().unwrap());
        }
        connect_async(req).await.map(|(s, _)| s)
    }

    fn origin(&self) -> String {
        format!("http://{}", self.addr)
    }
}

async fn next_json(socket: &mut Socket) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), socket.next()).await.expect("a message in time");
        match msg.expect("socket open").expect("no error") {
            Message::Text(t) => return serde_json::from_str(t.as_str()).unwrap(),
            _ => continue,
        }
    }
}

/// Reads until a message of the given type arrives; returns it.
async fn next_of(socket: &mut Socket, kind: &str) -> Value {
    for _ in 0..10 {
        let m = next_json(socket).await;
        if m["type"] == kind {
            return m;
        }
    }
    panic!("no {kind} message");
}

#[sqlx::test(migrations = "./migrations")]
async fn websocket_pushes_notifications_and_changes(db: PgPool) {
    let c = Ctx::new(db).await;
    let server = serve(&c.app).await;
    let origin = server.origin();
    let mut ann = server.connect(Some(&c.ann.cookie), Some(&origin)).await.unwrap();
    let mut bob = server.connect(Some(&c.bob.cookie), Some(&origin)).await.unwrap();
    let mut eve = server.connect(Some(&c.eve.cookie), Some(&origin)).await.unwrap();
    for s in [&mut ann, &mut bob, &mut eve] {
        assert_eq!(next_json(s).await, json!({ "type": "unread", "count": 0 }));
    }

    // bob comments: ann gets the notification, the new count and the change hint; bob only the hint.
    let t = c.thread(&c.bob, "Why?").await;
    let n = next_of(&mut ann, "notification").await;
    assert_eq!(n["notification"]["kind"], "thread_created");
    assert_eq!(n["notification"]["thread_id"], t["id"]);
    assert_eq!(n["notification"]["actor"]["name"], "bob");
    assert_eq!(next_json(&mut ann).await, json!({ "type": "unread", "count": 1 }));
    let changed = json!({ "type": "project_changed", "project_id": c.pid, "what": "comments" });
    assert_eq!(next_json(&mut ann).await, changed);
    assert_eq!(next_json(&mut bob).await, changed);

    // A file text save is announced to all members (the saver's tabs included), without content.
    let (_, f) = c.req(&c.cy, "GET", &format!("/files/{}", c.file), None).await;
    let body = json!({ "text": format!("{V1}\n"), "base_version": f["version"] });
    assert_eq!(c.req(&c.cy, "PUT", &format!("/files/{}", c.file), Some(body)).await.0, StatusCode::OK);
    let files = json!({ "type": "project_changed", "project_id": c.pid, "what": "files" });
    assert_eq!(next_json(&mut bob).await, files);
    assert_eq!(next_json(&mut ann).await, files);

    // Marking as read updates the counter of every tab.
    let (status, _) = c.api(&c.ann, "POST", "/api/notifications/read", Some(json!({ "all": true }))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(next_json(&mut ann).await, json!({ "type": "unread", "count": 0 }));

    // A non-member hears nothing about the project; the next thing it gets is its own message.
    let (status, _) = c.api(&c.eve, "POST", "/api/notifications/read", Some(json!({ "all": true }))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(next_json(&mut eve).await, json!({ "type": "unread", "count": 0 }));
}

#[sqlx::test(migrations = "./migrations")]
async fn websocket_rejects_foreign_origins_and_anonymous_callers(db: PgPool) {
    let c = Ctx::new(db).await;
    let server = serve(&c.app).await;
    let status = |r: Result<Socket, WsError>| match r {
        Err(WsError::Http(resp)) => resp.status().as_u16(),
        Ok(_) => 101,
        Err(e) => panic!("{e}"),
    };
    let own = server.origin();
    assert_eq!(status(server.connect(Some(&c.ann.cookie), Some("http://evil.example")).await), 403);
    assert_eq!(status(server.connect(Some(&c.ann.cookie), Some("https://localhost:3000")).await), 403);
    assert_eq!(status(server.connect(Some(&c.ann.cookie), None).await), 403, "no Origin");
    assert_eq!(status(server.connect(None, Some(&own)).await), 401, "no session");
    assert_eq!(status(server.connect(Some("schematic_session=bogus"), Some(&own)).await), 401);
    assert_eq!(status(server.connect(Some(&c.ann.cookie), Some(&own)).await), 101);

    // Behind a proxy the browser's origin matches X-Forwarded-Host.
    let mut req = format!("ws://{}/api/ws", server.addr).into_client_request().unwrap();
    req.headers_mut().insert(header::COOKIE, c.ann.cookie.parse().unwrap());
    req.headers_mut().insert(header::ORIGIN, "https://schematic.example".parse().unwrap());
    req.headers_mut().insert("x-forwarded-host", "schematic.example".parse().unwrap());
    assert!(connect_async(req).await.is_ok());
}
