//! API tokens: lifecycle, bearer authentication, scopes, project limits, attribution (need Postgres).

mod common;

use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

const TEXT: &str = "postgres d { table users { id int [pk]\n mail text } }";

/// How a request authenticates.
#[derive(Clone, Copy)]
enum Auth<'a> {
    None,
    Cookie(&'a str),
    Bearer(&'a str),
    Both(&'a str, &'a str),
}

async fn call_with(
    app: &Router,
    method: &str,
    uri: &str,
    auth: Auth<'_>,
    extra: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    match auth {
        Auth::None => {}
        Auth::Cookie(c) => req = req.header(header::COOKIE, c),
        Auth::Bearer(t) => req = req.header(header::AUTHORIZATION, format!("Bearer {t}")),
        Auth::Both(c, t) => req = req.header(header::COOKIE, c).header(header::AUTHORIZATION, format!("Bearer {t}")),
    }
    for (k, v) in extra {
        req = req.header(*k, *v);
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

async fn call(app: &Router, method: &str, uri: &str, auth: Auth<'_>, body: Option<Value>) -> (StatusCode, Value) {
    call_with(app, method, uri, auth, &[], body).await
}

async fn signup(app: &Router, name: &str) -> String {
    let req = Request::post("/api/auth/signup")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "email": format!("{name}@x.io"), "name": name, "password": "correct horse" }).to_string(),
        ))
        .unwrap();
    let (status, headers, _) = send(app, req).await;
    assert_eq!(status, StatusCode::CREATED);
    headers[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_owned()
}

struct Ctx {
    app: Router,
    _dir: tempfile::TempDir,
    db: PgPool,
    ann: String,
    pid: String,
    file: String,
}

impl Ctx {
    async fn new(db: PgPool) -> Self {
        let (app, dir) = test_app(db.clone());
        let ann = signup(&app, "ann").await;
        let (_, p) = call(&app, "POST", "/api/projects", Auth::Cookie(&ann), Some(json!({ "name": "Shop" }))).await;
        let pid = p["id"].as_str().unwrap().to_owned();
        let (_, files) = call(&app, "GET", &format!("/api/projects/{pid}/files"), Auth::Cookie(&ann), None).await;
        let file = files[0]["id"].as_str().unwrap().to_owned();
        let ctx = Ctx { app, _dir: dir, db, ann, pid, file };
        let (status, _) = ctx.save(Auth::Cookie(&ctx.ann), TEXT, 1).await;
        assert_eq!(status, StatusCode::OK);
        ctx
    }

    /// Creates a token as ann; returns the whole response.
    async fn token(&self, body: Value) -> Value {
        let (status, v) = call(&self.app, "POST", "/api/tokens", Auth::Cookie(&self.ann), Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{v}");
        v
    }

    async fn save(&self, auth: Auth<'_>, text: &str, base: i64) -> (StatusCode, Value) {
        let uri = format!("/api/projects/{}/files/{}", self.pid, self.file);
        call(&self.app, "PUT", &uri, auth, Some(json!({ "text": text, "base_version": base }))).await
    }

    async fn req(&self, method: &str, path: &str, auth: Auth<'_>, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, &format!("/api/projects/{}{path}", self.pid), auth, body).await
    }

    async fn thread(&self, auth: Auth<'_>) -> (StatusCode, Value) {
        let body = json!({ "file_id": self.file, "table": "users", "column": "mail", "body": "Why text?" });
        self.req("POST", "/comments", auth, Some(body)).await
    }
}

fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn create_list_and_revoke(db: PgPool) {
    let c = Ctx::new(db).await;
    let made = c.token(json!({ "name": "  Claude Code ", "scopes": ["write"], "expires_in_days": 30 })).await;
    let token = s(&made["token"]);
    assert!(token.starts_with("sch_") && token.len() == 47, "{token}");
    assert_eq!(made["name"], "Claude Code");
    assert_eq!(s(&made["prefix"]), &token[4..12]);
    assert_eq!(made["scopes"], json!(["read", "write"]));
    assert_eq!(made["projects"], Value::Null);
    assert!(made["expires_at"].is_string());
    assert_eq!(made["revoked"], false);

    // Listed without the secret.
    let (status, list) = call(&c.app, "GET", "/api/tokens", Auth::Cookie(&c.ann), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], made["id"]);
    assert!(list[0].get("token").is_none());
    assert!(!list.to_string().contains(token));
    assert_eq!(list[0]["last_used_at"], Value::Null);

    // Only the hash is stored.
    let stored: Vec<u8> = sqlx::query_scalar("select token_hash from api_tokens").fetch_one(&c.db).await.unwrap();
    assert_eq!(stored.len(), 32);

    // Another user cannot see or revoke it.
    let bob = signup(&c.app, "bob").await;
    let (_, theirs) = call(&c.app, "GET", "/api/tokens", Auth::Cookie(&bob), None).await;
    assert_eq!(theirs, json!([]));
    let uri = format!("/api/tokens/{}", s(&made["id"]));
    assert_eq!(call(&c.app, "DELETE", &uri, Auth::Cookie(&bob), None).await.0, StatusCode::NOT_FOUND);

    assert_eq!(call(&c.app, "DELETE", &uri, Auth::Cookie(&c.ann), None).await.0, StatusCode::NO_CONTENT);
    assert_eq!(call(&c.app, "DELETE", &uri, Auth::Cookie(&c.ann), None).await.0, StatusCode::NO_CONTENT);
    let (_, list) = call(&c.app, "GET", "/api/tokens", Auth::Cookie(&c.ann), None).await;
    assert_eq!(list[0]["revoked"], true);
    // The row stays.
    let rows: i64 = sqlx::query_scalar("select count(*) from api_tokens").fetch_one(&c.db).await.unwrap();
    assert_eq!(rows, 1);
    assert_eq!(call(&c.app, "GET", "/api/projects", Auth::Bearer(token), None).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(call(&c.app, "GET", "/api/tokens", Auth::None, None).await.0, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn creation_is_validated(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    let (_, bp) = call(&c.app, "POST", "/api/projects", Auth::Cookie(&bob), Some(json!({ "name": "Bobs" }))).await;
    for body in [
        json!({ "name": "  " }),
        json!({ "name": "x".repeat(101) }),
        json!({ "name": "a", "scopes": ["admin"] }),
        json!({ "name": "a", "project_ids": [] }),
        json!({ "name": "a", "project_ids": [bp["id"]] }),
        json!({ "name": "a", "project_ids": ["019e0000-0000-7000-8000-000000000000"] }),
        json!({ "name": "a", "expires_in_days": 0 }),
    ] {
        let (status, _) = call(&c.app, "POST", "/api/tokens", Auth::Cookie(&c.ann), Some(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
    // No scopes at all means read only; names may repeat.
    let t = c.token(json!({ "name": "a" })).await;
    assert_eq!(t["scopes"], json!(["read"]));
    c.token(json!({ "name": "a", "scopes": ["comment", "read", "comment"], "project_ids": [c.pid] })).await;
}

#[sqlx::test(migrations = "./migrations")]
async fn at_most_50_active_tokens(db: PgPool) {
    let c = Ctx::new(db).await;
    let mut first = None;
    for i in 0..50 {
        let t = c.token(json!({ "name": format!("t{i}") })).await;
        first.get_or_insert(t);
    }
    let (status, v) =
        call(&c.app, "POST", "/api/tokens", Auth::Cookie(&c.ann), Some(json!({ "name": "one more" }))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{v}");
    // Revoking frees a slot.
    let uri = format!("/api/tokens/{}", s(&first.unwrap()["id"]));
    assert_eq!(call(&c.app, "DELETE", &uri, Auth::Cookie(&c.ann), None).await.0, StatusCode::NO_CONTENT);
    c.token(json!({ "name": "one more" })).await;
}

#[sqlx::test(migrations = "./migrations")]
async fn a_token_authenticates_as_its_user(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.token(json!({ "name": "Claude Code", "scopes": ["comment"] })).await;
    let token = s(&t["token"]);
    let (status, me) = call(&c.app, "GET", "/api/auth/me", Auth::Bearer(token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["user"]["name"], "ann");
    assert_eq!(me["token"]["name"], "Claude Code");
    assert_eq!(me["token"]["scopes"], json!(["read", "comment"]));
    let (_, me) = call(&c.app, "GET", "/api/auth/me", Auth::Cookie(&c.ann), None).await;
    assert_eq!(me["token"], Value::Null);
    // Case-insensitive scheme.
    let req =
        Request::get("/api/projects").header(header::AUTHORIZATION, format!("bearer {token}")).body(Body::empty());
    assert_eq!(send(&c.app, req.unwrap()).await.0, StatusCode::OK);
    // The project list shows the capped role.
    let (_, list) = call(&c.app, "GET", "/api/projects", Auth::Bearer(token), None).await;
    assert_eq!(list[0]["role"], "commenter");
    let (_, p) = c.req("GET", "", Auth::Bearer(token), None).await;
    assert_eq!(p["role"], "commenter");
}

#[sqlx::test(migrations = "./migrations")]
async fn scopes_cap_the_role(db: PgPool) {
    let c = Ctx::new(db).await;
    let read = c.token(json!({ "name": "r", "scopes": ["read"] })).await;
    let comment = c.token(json!({ "name": "c", "scopes": ["comment"] })).await;
    let write = c.token(json!({ "name": "w", "scopes": ["write"] })).await;
    let (read, comment, write) = (s(&read["token"]), s(&comment["token"]), s(&write["token"]));

    // Read: GET only.
    assert_eq!(c.req("GET", &format!("/files/{}", c.file), Auth::Bearer(read), None).await.0, StatusCode::OK);
    assert_eq!(c.save(Auth::Bearer(read), "postgres d { }", 2).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.thread(Auth::Bearer(read)).await.0, StatusCode::FORBIDDEN);
    let publish = Some(json!({ "message": "m" }));
    assert_eq!(c.req("POST", "/revisions", Auth::Bearer(read), publish.clone()).await.0, StatusCode::FORBIDDEN);

    // Comment: comments, but no file saves or publishing.
    assert_eq!(c.save(Auth::Bearer(comment), "postgres d { }", 2).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("POST", "/revisions", Auth::Bearer(comment), publish.clone()).await.0, StatusCode::FORBIDDEN);
    let (status, thread) = c.thread(Auth::Bearer(comment)).await;
    assert_eq!(status, StatusCode::CREATED, "{thread}");
    let tid = s(&thread["id"]);
    let reply = Some(json!({ "body": "ok" }));
    assert_eq!(
        c.req("POST", &format!("/comments/{tid}/replies"), Auth::Bearer(comment), reply).await.0,
        StatusCode::CREATED
    );

    // Write: saves and publishes, and also comments (write implies comment).
    let (status, saved) = c
        .save(Auth::Bearer(write), "postgres d { table users { id int [pk]\n mail text }\n table t { id int } }", 2)
        .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(c.req("POST", "/revisions", Auth::Bearer(write), publish).await.0, StatusCode::CREATED);
    assert_eq!(c.thread(Auth::Bearer(write)).await.0, StatusCode::CREATED);
    // Not beyond editor: no project deletion even for the owner's token.
    assert_eq!(c.req("DELETE", "", Auth::Bearer(write), None).await.0, StatusCode::FORBIDDEN);
    let (status, p) = c.req("GET", "", Auth::Cookie(&c.ann), None).await;
    assert_eq!(status, StatusCode::OK, "{p}");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_token_is_limited_by_the_users_own_role(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    let add = json!({ "email": "bob@x.io", "role": "viewer" });
    assert_eq!(c.req("POST", "/members", Auth::Cookie(&c.ann), Some(add)).await.0, StatusCode::CREATED);
    let (_, t) =
        call(&c.app, "POST", "/api/tokens", Auth::Cookie(&bob), Some(json!({ "name": "w", "scopes": ["write"] })))
            .await;
    let token = s(&t["token"]);
    // Editor scope does not lift a viewer.
    assert_eq!(c.save(Auth::Bearer(token), "postgres d { }", 2).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("GET", "", Auth::Bearer(token), None).await.0, StatusCode::OK);
    // Removing the membership removes the access.
    let uid = {
        let (_, me) = call(&c.app, "GET", "/api/auth/me", Auth::Cookie(&bob), None).await;
        s(&me["user"]["id"]).to_owned()
    };
    let rm = c.req("DELETE", &format!("/members/{uid}"), Auth::Cookie(&c.ann), None).await;
    assert_eq!(rm.0, StatusCode::NO_CONTENT);
    assert_eq!(c.req("GET", "", Auth::Bearer(token), None).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn project_limits(db: PgPool) {
    let c = Ctx::new(db).await;
    let (_, other) =
        call(&c.app, "POST", "/api/projects", Auth::Cookie(&c.ann), Some(json!({ "name": "Other" }))).await;
    let other = s(&other["id"]);
    let t = c.token(json!({ "name": "one", "scopes": ["write"], "project_ids": [c.pid] })).await;
    assert_eq!(t["projects"], json!([{ "id": c.pid, "name": "Shop" }]));
    let token = s(&t["token"]);

    let (_, list) = call(&c.app, "GET", "/api/projects", Auth::Bearer(token), None).await;
    let ids: Vec<&str> = list.as_array().unwrap().iter().map(|p| s(&p["id"])).collect();
    assert_eq!(ids, [c.pid.as_str()]);
    let (_, all) = call(&c.app, "GET", "/api/projects", Auth::Cookie(&c.ann), None).await;
    assert_eq!(all.as_array().unwrap().len(), 2);

    assert_eq!(c.req("GET", "", Auth::Bearer(token), None).await.0, StatusCode::OK);
    for (method, path) in [("GET", ""), ("GET", "/files"), ("GET", "/revisions"), ("GET", "/comments")] {
        let uri = format!("/api/projects/{other}{path}");
        assert_eq!(call(&c.app, method, &uri, Auth::Bearer(token), None).await.0, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(call(&c.app, method, &uri, Auth::Cookie(&c.ann), None).await.0, StatusCode::OK, "{path}");
    }
    let uri = format!("/api/projects/{other}/files");
    let create = Some(json!({ "path": "x.schm" }));
    assert_eq!(call(&c.app, "POST", &uri, Auth::Bearer(token), create).await.0, StatusCode::NOT_FOUND);

    // The list shows the names also after the project is renamed.
    let rename = Some(json!({ "name": "Shop 2" }));
    assert_eq!(c.req("PATCH", "", Auth::Cookie(&c.ann), rename).await.0, StatusCode::OK);
    let (_, tokens) = call(&c.app, "GET", "/api/tokens", Auth::Cookie(&c.ann), None).await;
    assert_eq!(tokens[0]["projects"][0]["name"], "Shop 2");
}

#[sqlx::test(migrations = "./migrations")]
async fn tokens_cannot_manage_access(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    let t = c.token(json!({ "name": "all", "scopes": ["comment", "write"] })).await;
    let token = Auth::Bearer(s(&t["token"]));

    // Members and share links: viewing members is fine, managing them is not.
    assert_eq!(c.req("GET", "/members", token, None).await.0, StatusCode::OK);
    let add = Some(json!({ "email": "bob@x.io", "role": "viewer" }));
    assert_eq!(c.req("POST", "/members", token, add.clone()).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("POST", "/members", Auth::Cookie(&c.ann), add).await.0, StatusCode::CREATED);
    let (_, me) = call(&c.app, "GET", "/api/auth/me", Auth::Cookie(&bob), None).await;
    let uid = s(&me["user"]["id"]);
    let change = Some(json!({ "role": "editor" }));
    assert_eq!(c.req("PATCH", &format!("/members/{uid}"), token, change).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("DELETE", &format!("/members/{uid}"), token, None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("GET", "/share-links", token, None).await.0, StatusCode::FORBIDDEN);
    let link = Some(json!({ "role": "viewer" }));
    assert_eq!(c.req("POST", "/share-links", token, link.clone()).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("DELETE", &format!("/share-links/{uid}"), token, None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req("DELETE", "", token, None).await.0, StatusCode::FORBIDDEN);
    // Creating projects and marking notifications read are for people too.
    let new = Some(json!({ "name": "New" }));
    assert_eq!(call(&c.app, "POST", "/api/projects", token, new).await.0, StatusCode::FORBIDDEN);
    let read = Some(json!({ "all": true }));
    assert_eq!(call(&c.app, "POST", "/api/notifications/read", token, read).await.0, StatusCode::FORBIDDEN);
    assert_eq!(call(&c.app, "GET", "/api/notifications", token, None).await.0, StatusCode::OK);
    assert_eq!(call(&c.app, "GET", "/api/notifications/unread_count", token, None).await.0, StatusCode::OK);

    // Accepting a share link: a token is not a person.
    let (_, made) = c.req("POST", "/share-links", Auth::Cookie(&c.ann), link).await;
    let share = s(&made["token"]);
    let join = call(&c.app, "POST", &format!("/api/share/{share}/join"), token, None).await;
    assert_eq!(join.0, StatusCode::FORBIDDEN);
    let (_, info) = call(&c.app, "GET", &format!("/api/share/{share}"), token, None).await;
    assert_eq!(info["role"], "viewer");
    let (_, bob_members) = c.req("GET", "/members", Auth::Cookie(&c.ann), None).await;
    assert_eq!(bob_members.as_array().unwrap().len(), 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn tokens_cannot_make_tokens_or_use_the_socket(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.token(json!({ "name": "all", "scopes": ["write"] })).await;
    let token = Auth::Bearer(s(&t["token"]));
    let body = Some(json!({ "name": "child" }));
    let (status, v) = call(&c.app, "POST", "/api/tokens", token, body).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(s(&v["error"]["message"]).contains("API tokens"));
    assert_eq!(call(&c.app, "GET", "/api/tokens", token, None).await.0, StatusCode::FORBIDDEN);
    let uri = format!("/api/tokens/{}", s(&t["id"]));
    assert_eq!(call(&c.app, "DELETE", &uri, token, None).await.0, StatusCode::FORBIDDEN);

    // Even a well-formed handshake is refused.
    let host = "localhost";
    let upgrade = [
        ("host", host),
        ("origin", "http://localhost"),
        ("connection", "upgrade"),
        ("upgrade", "websocket"),
        ("sec-websocket-version", "13"),
        ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ=="),
    ];
    let (status, v) = call_with(&c.app, "GET", "/api/ws", token, &upgrade, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(s(&v["error"]["message"]).contains("WebSocket"));
    // Token plus cookie: still the token.
    let both = Auth::Both(&c.ann, s(&t["token"]));
    assert_eq!(call_with(&c.app, "GET", "/api/ws", both, &upgrade, None).await.0, StatusCode::FORBIDDEN);
}

#[sqlx::test(migrations = "./migrations")]
async fn bad_tokens_are_401_and_never_anonymous(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.token(json!({ "name": "short lived" })).await;
    let token = s(&t["token"]);
    // A public share link would let an anonymous caller in; a bad token must still not fall back to that.
    let (_, link) = c.req("POST", "/share-links", Auth::Cookie(&c.ann), Some(json!({ "role": "viewer" }))).await;
    let share = [("x-share-token", s(&link["token"]))];
    let uri = format!("/api/projects/{}", c.pid);
    assert_eq!(call_with(&c.app, "GET", &uri, Auth::None, &share, None).await.0, StatusCode::OK);

    // Expired.
    sqlx::query("update api_tokens set expires_at = now() - interval '1 second'").execute(&c.db).await.unwrap();
    assert_eq!(call_with(&c.app, "GET", &uri, Auth::Bearer(token), &share, None).await.0, StatusCode::UNAUTHORIZED);
    sqlx::query("update api_tokens set expires_at = null").execute(&c.db).await.unwrap();
    assert_eq!(call_with(&c.app, "GET", &uri, Auth::Bearer(token), &share, None).await.0, StatusCode::OK);
    // Revoked.
    sqlx::query("update api_tokens set revoked_at = now()").execute(&c.db).await.unwrap();
    assert_eq!(call_with(&c.app, "GET", &uri, Auth::Bearer(token), &share, None).await.0, StatusCode::UNAUTHORIZED);
    // Unknown, malformed; a valid cookie next to a bad bearer does not rescue it.
    for bad in ["sch_nope", "garbage", "", &format!("sch_{}", "A".repeat(43))] {
        assert_eq!(call(&c.app, "GET", &uri, Auth::Bearer(bad), None).await.0, StatusCode::UNAUTHORIZED, "{bad}");
        assert_eq!(call(&c.app, "GET", &uri, Auth::Both(&c.ann, bad), None).await.0, StatusCode::UNAUTHORIZED, "{bad}");
    }
    // A session cookie is not a bearer token.
    let cookie_value = c.ann.split('=').nth(1).unwrap();
    assert_eq!(call(&c.app, "GET", &uri, Auth::Bearer(cookie_value), None).await.0, StatusCode::UNAUTHORIZED);
    // The error body is the usual one.
    let (_, v) = call(&c.app, "GET", &uri, Auth::Bearer("sch_nope"), None).await;
    assert_eq!(v["error"]["code"], "unauthorized");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_bearer_token_beats_cookie_and_share_token(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    let (_, link) = c.req("POST", "/share-links", Auth::Cookie(&c.ann), Some(json!({ "role": "viewer" }))).await;
    let share = [("x-share-token", s(&link["token"]))];
    let (_, t) = call(&c.app, "POST", "/api/tokens", Auth::Cookie(&bob), Some(json!({ "name": "bobs" }))).await;
    let uri = format!("/api/projects/{}", c.pid);
    // Bob is no member: the share token does not help his API token, but it does his browser.
    assert_eq!(
        call_with(&c.app, "GET", &uri, Auth::Bearer(s(&t["token"])), &share, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(call_with(&c.app, "GET", &uri, Auth::Cookie(&bob), &share, None).await.0, StatusCode::OK);
    // With both, the bearer token decides (the cookie is ignored).
    let both = Auth::Both(&bob, s(&t["token"]));
    assert_eq!(call_with(&c.app, "GET", &uri, both, &[], None).await.0, StatusCode::NOT_FOUND);
    let (_, me) = call(&c.app, "GET", "/api/auth/me", both, None).await;
    assert_eq!(me["token"]["name"], "bobs");
}

#[sqlx::test(migrations = "./migrations")]
async fn bearer_requests_skip_the_origin_check(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.token(json!({ "name": "w", "scopes": ["write"] })).await;
    let token = s(&t["token"]);
    let foreign = [("origin", "https://evil.example"), ("host", "localhost")];
    let publish = Some(json!({ "message": "m" }));
    let uri = format!("/api/projects/{}/revisions", c.pid);
    // The cookie is still guarded.
    let (status, _) = call_with(&c.app, "POST", &uri, Auth::Cookie(&c.ann), &foreign, publish.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // The bearer token is not (nor with a cookie next to it, which is ignored).
    let (status, v) = call_with(&c.app, "POST", &uri, Auth::Bearer(token), &foreign, publish.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{v}");
    let again = c.save(Auth::Bearer(token), "postgres d { }", 2).await;
    assert_eq!(again.0, StatusCode::OK);
    let (status, _) = call_with(&c.app, "POST", &uri, Auth::Both(&c.ann, token), &foreign, publish).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[sqlx::test(migrations = "./migrations")]
async fn last_used_is_updated_at_most_once_a_minute(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.token(json!({ "name": "w" })).await;
    let token = Auth::Bearer(s(&t["token"]));
    let used = || async {
        let v: Option<time::OffsetDateTime> =
            sqlx::query_scalar("select last_used_at from api_tokens").fetch_one(&c.db).await.unwrap();
        v
    };
    assert!(used().await.is_none());
    assert_eq!(call(&c.app, "GET", "/api/projects", token, None).await.0, StatusCode::OK);
    let first = used().await.expect("set by the first request");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(call(&c.app, "GET", "/api/projects", token, None).await.0, StatusCode::OK);
    assert_eq!(used().await, Some(first), "not written again within a minute");
    sqlx::query("update api_tokens set last_used_at = now() - interval '2 minutes'").execute(&c.db).await.unwrap();
    assert_eq!(call(&c.app, "GET", "/api/projects", token, None).await.0, StatusCode::OK);
    assert!(used().await.unwrap() >= first);
    let (_, list) = call(&c.app, "GET", "/api/tokens", Auth::Cookie(&c.ann), None).await;
    assert!(list[0]["last_used_at"].is_string());
}

/// Polls until the background event handling has stored the notification.
async fn notifications_of(app: &Router, who: &str, want: usize) -> Value {
    for _ in 0..50 {
        let (_, list) = call(app, "GET", "/api/notifications", Auth::Cookie(who), None).await;
        if list.as_array().unwrap().len() >= want {
            return list;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("no notification arrived");
}

#[sqlx::test(migrations = "./migrations")]
async fn changes_made_with_a_token_show_the_agent(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    let add = Some(json!({ "email": "bob@x.io", "role": "editor" }));
    assert_eq!(c.req("POST", "/members", Auth::Cookie(&c.ann), add).await.0, StatusCode::CREATED);
    let t = c.token(json!({ "name": "Claude Code", "scopes": ["write"] })).await;
    let token = Auth::Bearer(s(&t["token"]));
    let agent = json!({ "token_id": t["id"], "name": "Claude Code" });

    // File save.
    let (status, _) = c.save(token, "postgres d { table users { id int [pk]\n mail text\n age int } }", 2).await;
    assert_eq!(status, StatusCode::OK);
    let (_, files) = c.req("GET", "/files", Auth::Cookie(&bob), None).await;
    assert_eq!(files[0]["updated_by"], "ann");
    assert_eq!(files[0]["agent"], agent);
    let (_, file) = c.req("GET", &format!("/files/{}", c.file), Auth::Cookie(&bob), None).await;
    assert_eq!(file["agent"], agent);

    // Publish.
    let (status, rev) = c.req("POST", "/revisions", token, Some(json!({ "message": "Add age" }))).await;
    assert_eq!(status, StatusCode::CREATED, "{rev}");
    assert_eq!(rev["agent"], agent);
    assert_eq!(rev["created_by"]["name"], "ann");
    let (_, list) = c.req("GET", "/revisions", Auth::Cookie(&bob), None).await;
    assert_eq!(list[0]["agent"], agent);
    let (_, detail) = c.req("GET", "/revisions/1", Auth::Cookie(&bob), None).await;
    assert_eq!(detail["agent"], agent);
    let n = notifications_of(&c.app, &bob, 1).await;
    assert_eq!(n[0]["kind"], "revision_published");
    assert_eq!(n[0]["actor"]["name"], "ann");
    assert_eq!(n[0]["agent"], agent);

    // Comments: thread, reply, edit.
    let (status, thread) = c.thread(token).await;
    assert_eq!(status, StatusCode::CREATED, "{thread}");
    assert_eq!(thread["comments"][0]["agent"], agent);
    let tid = s(&thread["id"]);
    let (_, reply) = c.req("POST", &format!("/comments/{tid}/replies"), token, Some(json!({ "body": "More" }))).await;
    assert_eq!(reply["agent"], agent);
    let n = notifications_of(&c.app, &bob, 2).await;
    assert_eq!(n[0]["kind"], "thread_created");
    assert_eq!(n[0]["agent"], agent);
    // People have no agent.
    let (_, human) =
        c.req("POST", &format!("/comments/{tid}/replies"), Auth::Cookie(&bob), Some(json!({ "body": "Hi" }))).await;
    assert_eq!(human["agent"], Value::Null);
    // Editing as a person clears the agent of that comment (the text is theirs now).
    let cid = s(&reply["id"]);
    let edit = c
        .req("PATCH", &format!("/comments/{tid}/{cid}"), Auth::Cookie(&c.ann), Some(json!({ "body": "Edited" })))
        .await;
    assert_eq!(edit.1["agent"], Value::Null);
    let edit = c.req("PATCH", &format!("/comments/{tid}/{cid}"), token, Some(json!({ "body": "Again" }))).await;
    assert_eq!(edit.1["agent"], agent);
    let (_, threads) = c.req("GET", "/comments", Auth::Cookie(&bob), None).await;
    assert_eq!(threads[0]["comments"][0]["agent"], agent);

    // A reply to the agent's thread notifies its user with the replier as actor, no agent.
    let n = notifications_of(&c.app, &c.ann, 1).await;
    assert!(n.as_array().unwrap().iter().all(|x| x["agent"] == Value::Null));

    // Revoking keeps the name everywhere.
    let uri = format!("/api/tokens/{}", s(&t["id"]));
    assert_eq!(call(&c.app, "DELETE", &uri, Auth::Cookie(&c.ann), None).await.0, StatusCode::NO_CONTENT);
    let (_, list) = c.req("GET", "/revisions", Auth::Cookie(&bob), None).await;
    assert_eq!(list[0]["agent"], agent);
    let n = notifications_of(&c.app, &bob, 1).await;
    assert!(n.as_array().unwrap().iter().any(|x| x["agent"] == agent));

    // A person saving afterwards takes the file back from the agent.
    let (_, saved) = c.req("GET", &format!("/files/{}", c.file), Auth::Cookie(&c.ann), None).await;
    let human = c.save(Auth::Cookie(&c.ann), "postgres d { }", saved["version"].as_i64().unwrap()).await;
    assert_eq!(human.0, StatusCode::OK);
    let (_, f) = c.req("GET", &format!("/files/{}", c.file), Auth::Cookie(&bob), None).await;
    assert_eq!(f["agent"], Value::Null);
}

#[sqlx::test(migrations = "./migrations")]
async fn restore_and_rename_attribute_to_the_agent(db: PgPool) {
    let c = Ctx::new(db).await;
    assert_eq!(
        c.req("POST", "/revisions", Auth::Cookie(&c.ann), Some(json!({ "message": "v1" }))).await.0,
        StatusCode::CREATED
    );
    assert_eq!(c.save(Auth::Cookie(&c.ann), "postgres d { }", 2).await.0, StatusCode::OK);
    let t = c.token(json!({ "name": "Bot", "scopes": ["write"] })).await;
    let token = Auth::Bearer(s(&t["token"]));
    let (status, files) = c.req("POST", "/revisions/1/restore", token, None).await;
    assert_eq!(status, StatusCode::OK, "{files}");
    assert_eq!(files[0]["agent"]["name"], "Bot");
    let (status, _) =
        c.req("PATCH", &format!("/files/{}", c.file), Auth::Cookie(&c.ann), Some(json!({ "path": "b.schm" }))).await;
    assert_eq!(status, StatusCode::OK);
    let (_, files) = c.req("GET", "/files", Auth::Cookie(&c.ann), None).await;
    assert_eq!(files[0]["agent"], Value::Null);
}

#[sqlx::test(migrations = "./migrations")]
async fn notifications_of_a_limited_token_are_limited(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = signup(&c.app, "bob").await;
    // Bob is a member of two projects and comments in both; ann's token is limited to the first.
    let (_, second) = call(&c.app, "POST", "/api/projects", Auth::Cookie(&c.ann), Some(json!({ "name": "Two" }))).await;
    let second = s(&second["id"]);
    for pid in [c.pid.as_str(), second] {
        let add = Some(json!({ "email": "bob@x.io", "role": "editor" }));
        let uri = format!("/api/projects/{pid}/members");
        assert_eq!(call(&c.app, "POST", &uri, Auth::Cookie(&c.ann), add).await.0, StatusCode::CREATED);
        let uri = format!("/api/projects/{pid}/revisions");
        let (_, files) = call(&c.app, "GET", &format!("/api/projects/{pid}/files"), Auth::Cookie(&bob), None).await;
        let put = format!("/api/projects/{pid}/files/{}", s(&files[0]["id"]));
        let body = json!({ "text": TEXT, "base_version": files[0]["version"] });
        call(&c.app, "PUT", &put, Auth::Cookie(&bob), Some(body)).await;
        assert_eq!(
            call(&c.app, "POST", &uri, Auth::Cookie(&bob), Some(json!({ "message": "m" }))).await.0,
            StatusCode::CREATED
        );
    }
    let all = notifications_of(&c.app, &c.ann, 2).await;
    assert_eq!(all.as_array().unwrap().len(), 2);
    let t = c.token(json!({ "name": "lim", "project_ids": [c.pid] })).await;
    let token = Auth::Bearer(s(&t["token"]));
    let (_, list) = call(&c.app, "GET", "/api/notifications", token, None).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["project"]["id"], c.pid);
    let (_, count) = call(&c.app, "GET", "/api/notifications/unread_count", token, None).await;
    assert_eq!(count["count"], 1);
}
