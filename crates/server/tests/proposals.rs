//! Proposal API tests: create, review, edit, apply, reject, permissions, conflicts, notifications (need Postgres).

mod common;

use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

const V1: &str = "postgres d { table users { id int [pk]\n mail text }\n table orders { id int [pk] } }";
const V2: &str = "postgres d { table users { id int [pk]\n email text }\n table orders { id int [pk] } }";
const B1: &str = "postgres e { table items { id int [pk] } }";
const C1: &str = "postgres f { table logs { id int [pk] } }";
const LAYOUT: &str = r#"{"tables":{}}"#;

#[derive(Clone, Copy)]
enum Auth<'a> {
    None,
    Cookie(&'a str),
    Bearer(&'a str),
    Share(&'a str),
}

async fn call(app: &Router, method: &str, uri: &str, auth: Auth<'_>, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    match auth {
        Auth::None => {}
        Auth::Cookie(c) => req = req.header(header::COOKIE, c),
        Auth::Bearer(t) => req = req.header(header::AUTHORIZATION, format!("Bearer {t}")),
        Auth::Share(t) => req = req.header("x-share-token", t),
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

struct Person {
    cookie: String,
    email: String,
}

async fn signup(app: &Router, name: &str) -> Person {
    let email = format!("{name}@x.io");
    let req = Request::post("/api/auth/signup")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "email": email, "name": name, "password": "correct horse" }).to_string()))
        .unwrap();
    let (status, headers, _) = send(app, req).await;
    assert_eq!(status, StatusCode::CREATED);
    let cookie = headers[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_owned();
    Person { cookie, email }
}

struct Ctx {
    app: Router,
    _dir: tempfile::TempDir,
    db: PgPool,
    pid: String,
    /// Project owner.
    ann: Person,
    /// Commenter.
    bob: Person,
    /// Editor.
    cy: Person,
    /// Viewer.
    dee: Person,
    /// Commenter.
    eve: Person,
}

fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}

impl Ctx {
    /// Revision 1 has `schema.schm` (V1), `b.schm` (B1) and `c.schm` (C1); the draft equals it.
    async fn new(db: PgPool) -> Self {
        let (app, dir) = test_app(db.clone());
        let ann = signup(&app, "ann").await;
        let bob = signup(&app, "bob").await;
        let cy = signup(&app, "cy").await;
        let dee = signup(&app, "dee").await;
        let eve = signup(&app, "eve").await;
        let (_, p) = call(&app, "POST", "/api/projects", Auth::Cookie(&ann.cookie), Some(json!({ "name": "P" }))).await;
        let pid = p["id"].as_str().unwrap().to_owned();
        for (who, role) in [(&bob, "commenter"), (&cy, "editor"), (&dee, "viewer"), (&eve, "commenter")] {
            let body = json!({ "email": who.email, "role": role });
            let url = format!("/api/projects/{pid}/members");
            assert_eq!(call(&app, "POST", &url, Auth::Cookie(&ann.cookie), Some(body)).await.0, StatusCode::CREATED);
        }
        let c = Ctx { app, _dir: dir, db, pid, ann, bob, cy, dee, eve };
        c.set_draft("schema.schm", V1).await;
        c.set_draft("b.schm", B1).await;
        c.set_draft("c.schm", C1).await;
        assert_eq!(c.publish("first").await.0, StatusCode::CREATED);
        c
    }

    async fn req(&self, who: Auth<'_>, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, &format!("/api/projects/{}{path}", self.pid), who, body).await
    }

    async fn ann_req(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        self.req(Auth::Cookie(&self.ann.cookie), method, path, body).await
    }

    async fn publish(&self, message: &str) -> (StatusCode, Value) {
        self.ann_req("POST", "/revisions", Some(json!({ "message": message }))).await
    }

    /// Creates or saves a draft file as ann; returns its id.
    async fn set_draft(&self, path: &str, text: &str) -> String {
        let (_, files) = self.ann_req("GET", "/files", None).await;
        let existing = files.as_array().unwrap().iter().find(|f| f["path"] == path);
        match existing {
            Some(f) => {
                let uri = format!("/files/{}", s(&f["id"]));
                let body = json!({ "text": text, "base_version": f["version"] });
                assert_eq!(self.ann_req("PUT", &uri, Some(body)).await.0, StatusCode::OK);
                s(&f["id"]).to_owned()
            }
            None if path == "schema.schm" => unreachable!("the project starts with a schema.schm"),
            None => {
                let (status, f) = self.ann_req("POST", "/files", Some(json!({ "path": path, "text": text }))).await;
                assert_eq!(status, StatusCode::CREATED, "{f}");
                s(&f["id"]).to_owned()
            }
        }
    }

    async fn draft(&self) -> Vec<(String, String)> {
        let rows: Vec<(String, String)> =
            sqlx::query_as("select path, text from files where project_id = $1::uuid order by path")
                .bind(&self.pid)
                .fetch_all(&self.db)
                .await
                .unwrap();
        rows
    }

    async fn propose(&self, who: Auth<'_>, body: Value) -> (StatusCode, Value) {
        self.req(who, "POST", "/proposals", Some(body)).await
    }

    /// bob proposes the V2 rename in schema.schm on revision 1.
    async fn rename_proposal(&self) -> Value {
        let body =
            json!({ "title": "Rename mail", "base_revision": 1, "files": [{ "path": "schema.schm", "text": V2 }] });
        let (status, p) = self.propose(Auth::Cookie(&self.bob.cookie), body).await;
        assert_eq!(status, StatusCode::CREATED, "{p}");
        p
    }

    async fn settle(&self) {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    async fn notifications(&self, who: &Person) -> Vec<Value> {
        let (status, l) = call(&self.app, "GET", "/api/notifications?limit=100", Auth::Cookie(&who.cookie), None).await;
        assert_eq!(status, StatusCode::OK);
        l.as_array().unwrap().clone()
    }

    async fn wait_for(&self, who: &Person, n: usize) -> Vec<Value> {
        for _ in 0..100 {
            let l = self.notifications(who).await;
            if l.len() >= n {
                return l;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("expected {n} notifications");
    }

    /// A token of `owner` with the scopes.
    async fn token(&self, owner: &Person, scopes: Value) -> String {
        let body = json!({ "name": "Claude Code", "scopes": scopes });
        let (status, t) = call(&self.app, "POST", "/api/tokens", Auth::Cookie(&owner.cookie), Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{t}");
        s(&t["token"]).to_owned()
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn create_with_added_modified_and_deleted_files(db: PgPool) {
    let c = Ctx::new(db).await;
    let body = json!({
        "title": "  Restructure  ", "description": "Why", "base_revision": 1,
        "files": [
            { "path": "schema.schm", "text": V2 },
            { "path": "new.schm", "text": "postgres n { table t { id int } }" },
            { "path": "c.schm", "deleted": true },
        ],
    });
    let (status, p) = c.propose(Auth::Cookie(&c.bob.cookie), body).await;
    assert_eq!(status, StatusCode::CREATED, "{p}");
    assert_eq!(
        (p["number"].as_i64(), p["title"].as_str(), p["status"].as_str()),
        (Some(1), Some("Restructure"), Some("open"))
    );
    assert_eq!((p["base_revision"].as_i64(), p["description"].as_str()), (Some(1), Some("Why")));
    assert_eq!(p["author"]["name"], "bob");
    assert_eq!(p["agent"], Value::Null);
    assert_eq!(p["closed"], Value::Null);
    assert_eq!(p["conflicts"], json!([]));
    assert_eq!(
        p["files"],
        json!([
            { "path": "c.schm", "change": "deleted", "size": null },
            { "path": "new.schm", "change": "added", "size": "postgres n { table t { id int } }".len() },
            { "path": "schema.schm", "change": "modified", "size": V2.len() },
        ])
    );
    // The draft is untouched.
    assert_eq!(c.draft().await[0], ("b.schm".to_owned(), B1.to_owned()));
    assert_eq!(c.draft().await.len(), 3);

    // A modified file without layout keeps the base layout, a new one gets an empty layout.
    let (_, f) = c.ann_req("GET", "/files", None).await;
    let schema = f.as_array().unwrap().iter().find(|x| x["path"] == "schema.schm").unwrap();
    let uri = format!("/files/{}", s(&schema["id"]));
    c.ann_req("PUT", &uri, Some(json!({ "layout": LAYOUT, "base_version": schema["version"] }))).await;
    assert_eq!(c.publish("layout").await.0, StatusCode::CREATED);
    let body = json!({ "title": "t", "base_revision": 2, "files": [{ "path": "schema.schm", "text": V2 }, { "path": "n2.schm" }] });
    let (_, p2) = c.propose(Auth::Cookie(&c.bob.cookie), body).await;
    let (_, f) = c.req(Auth::Cookie(&c.bob.cookie), "GET", "/proposals/2/file?path=schema.schm", None).await;
    assert_eq!((f["layout"].as_str(), f["base_layout"].as_str()), (Some(LAYOUT), Some(LAYOUT)));
    let (_, f) = c.req(Auth::Cookie(&c.bob.cookie), "GET", "/proposals/2/file?path=n2.schm", None).await;
    assert_eq!((f["text"].as_str(), f["layout"].as_str(), f["change"].as_str()), (Some(""), Some(""), Some("added")));
    assert_eq!(p2["number"], 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn create_is_validated(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = Auth::Cookie(&c.bob.cookie);
    let file = json!({ "path": "schema.schm", "text": V2 });
    let ok = |extra: Value| {
        let mut b = json!({ "title": "t", "base_revision": 1, "files": [file.clone()] });
        for (k, v) in extra.as_object().unwrap() {
            b[k] = v.clone();
        }
        b
    };

    // A file identical to the base is a no-op: 400 naming the paths.
    let body = json!({ "title": "t", "base_revision": 1, "files": [
        { "path": "schema.schm", "text": V2 }, { "path": "b.schm", "text": B1 }, { "path": "c.schm", "text": C1 }] });
    let (status, e) = c.propose(bob, body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let message = s(&e["error"]["message"]);
    assert!(message.contains("b.schm") && message.contains("c.schm") && !message.contains("schema.schm"), "{message}");

    for (what, body) in [
        ("unknown base", ok(json!({ "base_revision": 9 }))),
        ("base 0", ok(json!({ "base_revision": 0 }))),
        ("base text", ok(json!({ "base_revision": "1" }))),
        ("no files", ok(json!({ "files": [] }))),
        ("empty title", ok(json!({ "title": "  " }))),
        ("long title", ok(json!({ "title": "x".repeat(201) }))),
        ("long description", ok(json!({ "description": "x".repeat(20_001) }))),
        ("bad path", ok(json!({ "files": [{ "path": "../x.schm", "text": "" }] }))),
        ("wrong extension", ok(json!({ "files": [{ "path": "x.txt", "text": "" }] }))),
        ("twice", ok(json!({ "files": [file.clone(), file.clone()] }))),
        ("delete unknown", ok(json!({ "files": [{ "path": "nope.schm", "deleted": true }] }))),
        ("delete with text", ok(json!({ "files": [{ "path": "b.schm", "deleted": true, "text": "x" }] }))),
        ("revert on create", ok(json!({ "files": [{ "path": "b.schm", "revert": true }] }))),
        ("bad layout", ok(json!({ "files": [{ "path": "b.schm", "layout": "[1]" }] }))),
        ("huge text", ok(json!({ "files": [{ "path": "b.schm", "text": "x".repeat(16 * 1024 * 1024 + 1) }] }))),
        (
            "huge layout",
            ok(
                json!({ "files": [{ "path": "b.schm", "layout": format!("{{\"a\":\"{}\"}}", "x".repeat(8 * 1024 * 1024)) }] }),
            ),
        ),
        ("nul", ok(json!({ "files": [{ "path": "b.schm", "text": "a\u{0}b" }] }))),
    ] {
        let (status, e) = c.propose(bob, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{what}: {e}");
    }
    // base_revision is required, null is allowed (empty project): everything is then added.
    let missing = json!({ "title": "t", "files": [file.clone()] });
    assert_eq!(c.propose(bob, missing).await.0, StatusCode::BAD_REQUEST);
    let (status, p) = c.propose(bob, ok(json!({ "base_revision": null }))).await;
    assert_eq!(status, StatusCode::CREATED, "{p}");
    assert_eq!(p["base_revision"], Value::Null);
    assert_eq!(p["files"][0]["change"], "added");
    // Nothing failed left a proposal behind, and numbers did not skip.
    let (_, all) = c.req(bob, "GET", "/proposals?status=all", None).await;
    assert_eq!(all.as_array().unwrap().len(), 1);
    // Exactly the limits are fine.
    let body = ok(json!({ "title": "x".repeat(200), "description": "y".repeat(20_000) }));
    assert_eq!(c.propose(bob, body).await.0, StatusCode::CREATED);
}

#[sqlx::test(migrations = "./migrations")]
async fn list_filter_detail_file_and_diff(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = Auth::Cookie(&c.bob.cookie);
    let one = c.rename_proposal().await;
    let body = json!({ "title": "More", "base_revision": 1, "files": [
        { "path": "new.schm", "text": B1 }, { "path": "new2.schm", "text": B1 }, { "path": "b.schm", "text": C1 },
        { "path": "c.schm", "deleted": true }] });
    let (_, two) = c.propose(bob, body).await;
    assert_eq!((one["number"].as_i64(), two["number"].as_i64()), (Some(1), Some(2)));
    let (status, _) = c.req(bob, "POST", "/proposals/1/withdraw", None).await;
    assert_eq!(status, StatusCode::OK);

    let (_, open) = c.req(bob, "GET", "/proposals", None).await;
    assert_eq!(open.as_array().unwrap().len(), 1);
    let item = &open[0];
    assert_eq!(
        (item["number"].as_i64(), item["title"].as_str(), item["status"].as_str()),
        (Some(2), Some("More"), Some("open"))
    );
    assert_eq!(item["files"], json!({ "added": 2, "modified": 1, "deleted": 1 }));
    assert_eq!(
        (&item["conflicts"], &item["author"]["name"], &item["base_revision"]),
        (&json!(false), &json!("bob"), &json!(1))
    );
    assert!(item["created_at"].is_string() && item["updated_at"].is_string());
    assert!(item.get("description").is_none());
    let (_, closed) = c.req(bob, "GET", "/proposals?status=closed", None).await;
    assert_eq!(closed[0]["number"], 1);
    assert_eq!(closed[0]["status"], "withdrawn");
    assert_eq!(closed[0]["files"], json!({ "added": 0, "modified": 1, "deleted": 0 }));
    let (_, all) = c.req(bob, "GET", "/proposals?status=all", None).await;
    let numbers: Vec<i64> = all.as_array().unwrap().iter().map(|p| p["number"].as_i64().unwrap()).collect();
    assert_eq!(numbers, vec![2, 1]);
    let (_, page) = c.req(bob, "GET", "/proposals?status=all&before=2&limit=1", None).await;
    assert_eq!(page.as_array().unwrap().len(), 1);
    assert_eq!(page[0]["number"], 1);
    assert_eq!(c.req(bob, "GET", "/proposals?status=nope", None).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(c.req(bob, "GET", "/proposals?limit=0", None).await.0, StatusCode::BAD_REQUEST);

    // Detail of the closed one has the close info.
    let (status, d) = c.req(bob, "GET", "/proposals/1", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(d["status"], "withdrawn");
    assert_eq!(d["closed"]["by"]["name"], "bob");
    assert!(d["closed"]["at"].is_string());
    assert_eq!(d["closed"]["reason"], Value::Null);
    assert_eq!(c.req(bob, "GET", "/proposals/9", None).await.0, StatusCode::NOT_FOUND);

    // A file: proposed and base content.
    let (status, f) = c.req(bob, "GET", "/proposals/1/file?path=schema.schm", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (f["text"].as_str(), f["base_text"].as_str(), f["change"].as_str()),
        (Some(V2), Some(V1), Some("modified"))
    );
    assert_eq!(f["diagnostics"], json!([]));
    let (_, f) = c.req(bob, "GET", "/proposals/2/file?path=new.schm", None).await;
    assert_eq!(
        (f["text"].as_str(), f["base_text"].as_str(), f["change"].as_str()),
        (Some(B1), Some(""), Some("added"))
    );
    let (_, f) = c.req(bob, "GET", "/proposals/2/file?path=c.schm", None).await;
    assert_eq!(
        (f["text"].as_str(), f["base_text"].as_str(), f["change"].as_str()),
        (Some(""), Some(C1), Some("deleted"))
    );
    assert_eq!(c.req(bob, "GET", "/proposals/2/file?path=schema.schm", None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(c.req(bob, "GET", "/proposals/2/file", None).await.0, StatusCode::BAD_REQUEST);

    // Diff against the base shows the semantic rename; only the proposal's paths are listed.
    let (status, diff) = c.req(bob, "GET", "/proposals/1/diff", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(diff["files"].as_array().unwrap().len(), 1);
    assert_eq!(
        (diff["files"][0]["path"].as_str(), diff["files"][0]["status"].as_str()),
        (Some("schema.schm"), Some("changed"))
    );
    assert_eq!(diff["files"][0]["layout_changed"], false);
    let displays: Vec<&str> =
        diff["files"][0]["changes"].as_array().unwrap().iter().map(|x| s(&x["display"])).collect();
    assert_eq!(displays, vec!["→ column d.users.mail → d.users.email"]);
    let (_, diff) = c.req(bob, "GET", "/proposals/2/diff?against=base", None).await;
    let status: Vec<(&str, &str)> =
        diff["files"].as_array().unwrap().iter().map(|x| (s(&x["path"]), s(&x["status"]))).collect();
    assert_eq!(
        status,
        vec![("b.schm", "changed"), ("c.schm", "removed"), ("new.schm", "added"), ("new2.schm", "added")]
    );

    // Against the draft: after the draft got the rename itself, the proposal changes nothing there.
    c.set_draft("schema.schm", V2).await;
    let (_, diff) = c.req(bob, "GET", "/proposals/1/diff?against=draft", None).await;
    assert_eq!(diff["files"], json!([]));
    assert_eq!(c.req(bob, "GET", "/proposals/1/diff?against=7", None).await.0, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn permissions(db: PgPool) {
    let c = Ctx::new(db).await;
    let (ann, bob, cy, dee, eve) = (
        Auth::Cookie(&c.ann.cookie),
        Auth::Cookie(&c.bob.cookie),
        Auth::Cookie(&c.cy.cookie),
        Auth::Cookie(&c.dee.cookie),
        Auth::Cookie(&c.eve.cookie),
    );
    let new = |text: &str| json!({ "title": "t", "base_revision": 1, "files": [{ "path": "b.schm", "text": text }] });
    // Viewers and anonymous callers cannot create.
    assert_eq!(c.propose(dee, new("postgres a { table t { id int } }")).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.propose(Auth::None, new("x")).await.0, StatusCode::NOT_FOUND);
    // A stranger sees nothing.
    let stranger = signup(&c.app, "sam").await;
    assert_eq!(c.req(Auth::Cookie(&stranger.cookie), "GET", "/proposals", None).await.0, StatusCode::NOT_FOUND);
    // Commenters, editors and owners create.
    for who in [bob, cy, ann] {
        assert_eq!(
            c.propose(who, new(&format!("postgres a{} {{ table t {{ id int }} }}", 1))).await.0,
            StatusCode::CREATED
        );
    }
    // 1 is bob's, 2 is cy's, 3 is ann's. Everybody who can see the project reads.
    let (status, link) = c.ann_req("POST", "/share-links", Some(json!({ "role": "viewer" }))).await;
    assert_eq!(status, StatusCode::CREATED);
    let link = s(&link["token"]).to_owned();
    for who in [bob, cy, dee, eve, ann, Auth::Share(&link)] {
        for path in ["/proposals", "/proposals/1", "/proposals/1/file?path=b.schm", "/proposals/1/diff"] {
            assert_eq!(c.req(who, "GET", path, None).await.0, StatusCode::OK, "{path}");
        }
    }
    // An anonymous share-link visitor cannot create either.
    assert_eq!(c.propose(Auth::Share(&link), new("y")).await.0, StatusCode::FORBIDDEN);

    // Editing: the author, and editors; not another commenter or a viewer.
    let edit = json!({ "title": "renamed" });
    assert_eq!(c.req(eve, "PUT", "/proposals/1", Some(edit.clone())).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(dee, "PUT", "/proposals/1", Some(edit.clone())).await.0, StatusCode::FORBIDDEN);
    let (status, p) = c.req(bob, "PUT", "/proposals/1", Some(edit.clone())).await;
    assert_eq!((status, p["title"].as_str()), (StatusCode::OK, Some("renamed")));
    assert_eq!(c.req(cy, "PUT", "/proposals/1", Some(json!({ "title": "by editor" }))).await.0, StatusCode::OK);
    assert_eq!(c.req(bob, "PUT", "/proposals/2", Some(edit.clone())).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(ann, "PUT", "/proposals/1", Some(json!({ "description": "d" }))).await.0, StatusCode::OK);

    // Applying and rejecting need an editor; withdrawing is for the author only.
    let apply = json!({ "mode": "draft" });
    for who in [bob, eve, dee] {
        assert_eq!(c.req(who, "POST", "/proposals/1/apply", Some(apply.clone())).await.0, StatusCode::FORBIDDEN);
        assert_eq!(c.req(who, "POST", "/proposals/1/reject", None).await.0, StatusCode::FORBIDDEN);
    }
    assert_eq!(c.req(eve, "POST", "/proposals/1/withdraw", None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(cy, "POST", "/proposals/1/withdraw", None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(ann, "POST", "/proposals/1/withdraw", None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(bob, "POST", "/proposals/1/withdraw", None).await.0, StatusCode::OK);
    assert_eq!(c.req(cy, "POST", "/proposals/2/apply", Some(apply.clone())).await.0, StatusCode::OK);
    let (status, rejected) = c.req(ann, "POST", "/proposals/3/reject", Some(json!({ "reason": "  no  " }))).await;
    assert_eq!(
        (status, rejected["status"].as_str(), rejected["closed"]["reason"].as_str()),
        (StatusCode::OK, Some("rejected"), Some("no"))
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn tokens_follow_their_scopes(db: PgPool) {
    let c = Ctx::new(db).await;
    let comment = c.token(&c.bob, json!(["comment"])).await;
    let read = c.token(&c.bob, json!(["read"])).await;
    let write = c.token(&c.cy, json!(["write"])).await;
    let body =
        json!({ "title": "From an agent", "base_revision": 1, "files": [{ "path": "schema.schm", "text": V2 }] });

    assert_eq!(c.propose(Auth::Bearer(&read), body.clone()).await.0, StatusCode::FORBIDDEN);
    // A comment-scope token proposes but cannot edit the draft or apply.
    let (status, p) = c.propose(Auth::Bearer(&comment), body).await;
    assert_eq!(status, StatusCode::CREATED, "{p}");
    assert_eq!(p["author"]["name"], "bob");
    assert_eq!(p["agent"]["name"], "Claude Code");
    let (_, files) = c.ann_req("GET", "/files", None).await;
    let uri = format!("/files/{}", s(&files[0]["id"]));
    let put = json!({ "text": V2, "base_version": files[0]["version"] });
    assert_eq!(c.req(Auth::Bearer(&comment), "PUT", &uri, Some(put)).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        c.req(Auth::Bearer(&comment), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(c.req(Auth::Bearer(&comment), "POST", "/proposals/1/reject", None).await.0, StatusCode::FORBIDDEN);
    // The same user may edit and withdraw it with a session or with another token of theirs; a read token cannot.
    assert_eq!(
        c.req(Auth::Cookie(&c.bob.cookie), "PUT", "/proposals/1", Some(json!({ "title": "x" }))).await.0,
        StatusCode::OK
    );
    assert_eq!(
        c.req(Auth::Bearer(&read), "PUT", "/proposals/1", Some(json!({ "title": "y" }))).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        c.req(Auth::Bearer(&comment), "PUT", "/proposals/1", Some(json!({ "title": "z" }))).await.0,
        StatusCode::OK
    );
    // A write token of an editor applies; the draft shows the agent.
    let (status, p) = c.req(Auth::Bearer(&write), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert_eq!(p["closed"]["agent"]["name"], "Claude Code");
    let (_, files) = c.ann_req("GET", "/files", None).await;
    let schema = files.as_array().unwrap().iter().find(|f| f["path"] == "schema.schm").unwrap();
    assert_eq!((schema["updated_by"].as_str(), schema["agent"]["name"].as_str()), (Some("cy"), Some("Claude Code")));
}

#[sqlx::test(migrations = "./migrations")]
async fn apply_to_the_draft_creates_no_revision(db: PgPool) {
    let c = Ctx::new(db).await;
    let body = json!({ "title": "All kinds", "base_revision": 1, "files": [
        { "path": "schema.schm", "text": V2, "layout": LAYOUT },
        { "path": "new.schm", "text": B1 }, { "path": "c.schm", "deleted": true }] });
    c.propose(Auth::Cookie(&c.bob.cookie), body).await;
    let (_, before) = c.ann_req("GET", "/files", None).await;
    let version_of = |files: &Value, path: &str| {
        files.as_array().unwrap().iter().find(|f| f["path"] == path).map(|f| f["version"].as_i64().unwrap())
    };

    let (status, p) =
        c.req(Auth::Cookie(&c.cy.cookie), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert_eq!((p["status"].as_str(), p["applied_revision"].clone()), (Some("applied"), Value::Null));
    assert_eq!(p["closed"]["by"]["name"], "cy");
    assert_eq!(p["conflicts"], json!([]));
    let draft: Vec<String> = c.draft().await.into_iter().map(|(p, _)| p).collect();
    assert_eq!(draft, vec!["b.schm", "new.schm", "schema.schm"]);
    let texts = c.draft().await;
    assert_eq!(texts[2].1, V2);
    let (_, after) = c.ann_req("GET", "/files", None).await;
    assert_eq!(version_of(&after, "schema.schm"), version_of(&before, "schema.schm").map(|v| v + 1));
    // Untouched files keep their version and editor.
    assert_eq!(version_of(&after, "b.schm"), version_of(&before, "b.schm"));
    let b = after.as_array().unwrap().iter().find(|f| f["path"] == "b.schm").unwrap();
    assert_eq!(b["updated_by"], "ann");
    let schema = after.as_array().unwrap().iter().find(|f| f["path"] == "schema.schm").unwrap();
    assert_eq!(schema["updated_by"], "cy");
    let (_, revisions) = c.ann_req("GET", "/revisions", None).await;
    assert_eq!(revisions.as_array().unwrap().len(), 1);
    let layout: String =
        sqlx::query_scalar("select layout from files where path = 'schema.schm'").fetch_one(&c.db).await.unwrap();
    assert_eq!(layout, LAYOUT);
    // The draft now differs from revision 1, so it can be published.
    let (_, project) = c.ann_req("GET", "", None).await;
    assert_eq!(project["has_unpublished_changes"], true, "{project}");
    // Closed proposals cannot be applied again.
    let (status, e) =
        c.req(Auth::Cookie(&c.cy.cookie), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{e}");
}

#[sqlx::test(migrations = "./migrations")]
async fn apply_and_publish(db: PgPool) {
    let c = Ctx::new(db).await;
    c.rename_proposal().await;
    let cy = Auth::Cookie(&c.cy.cookie);
    for body in [json!({}), json!({ "mode": "later" }), json!({ "mode": "publish", "message": "  " })] {
        assert_eq!(c.req(cy, "POST", "/proposals/1/apply", Some(body)).await.0, StatusCode::BAD_REQUEST);
    }
    let (status, p) = c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": "publish" }))).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert_eq!((p["status"].as_str(), p["applied_revision"].as_i64()), (Some("applied"), Some(2)));
    let (_, r) = c.ann_req("GET", "/revisions/2", None).await;
    assert_eq!(r["message"], "Rename mail");
    assert_eq!(r["created_by"]["name"], "cy");
    assert_eq!(r["proposal"], json!({ "number": 1, "title": "Rename mail" }));
    let (_, list) = c.ann_req("GET", "/revisions", None).await;
    assert_eq!((&list[0]["proposal"]["number"], &list[1]["proposal"]), (&json!(1), &Value::Null));
    let proposal_id: Option<String> =
        sqlx::query_scalar("select proposal_id::text from revisions where number = 2").fetch_one(&c.db).await.unwrap();
    assert!(proposal_id.is_some());
    let (_, file) = c.ann_req("GET", "/revisions/2/file?path=schema.schm", None).await;
    assert_eq!(file["text"], V2);
    let (_, project) = c.ann_req("GET", "", None).await;
    assert_eq!(project["has_unpublished_changes"], false, "{project}");

    // A custom message; other draft changes (not conflicting) are published along.
    let body = json!({ "title": "More", "base_revision": 2, "files": [{ "path": "b.schm", "text": C1 }] });
    c.propose(Auth::Cookie(&c.bob.cookie), body).await;
    c.set_draft("c.schm", B1).await;
    let (status, p) =
        c.req(cy, "POST", "/proposals/2/apply", Some(json!({ "mode": "publish", "message": " Custom " }))).await;
    assert_eq!((status, p["applied_revision"].as_i64()), (StatusCode::OK, Some(3)));
    let (_, r) = c.ann_req("GET", "/revisions/3", None).await;
    assert_eq!(r["message"], "Custom");
    let (_, d) = c.ann_req("GET", "/revisions/3/file?path=c.schm", None).await;
    assert_eq!(d["text"], B1);
}

#[sqlx::test(migrations = "./migrations")]
async fn conflicts_with_draft_changes(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = Auth::Cookie(&c.bob.cookie);
    let cy = Auth::Cookie(&c.cy.cookie);
    let body = json!({ "title": "Two files", "base_revision": 1, "files": [
        { "path": "schema.schm", "text": V2 }, { "path": "b.schm", "text": C1 }, { "path": "c.schm", "deleted": true }] });
    c.propose(bob, body).await;
    // Someone edits schema.schm and an unrelated file after the base.
    let other = "postgres d { table users { id int [pk]\n mail text\n age int }\n table orders { id int [pk] } }";
    c.set_draft("schema.schm", other).await;
    c.set_draft("other.schm", B1).await;

    let (_, d) = c.req(bob, "GET", "/proposals/1", None).await;
    assert_eq!(d["conflicts"], json!([{ "path": "schema.schm", "reason": "draft_changed" }]));
    let (_, l) = c.req(bob, "GET", "/proposals", None).await;
    assert_eq!(l[0]["conflicts"], true);

    for mode in ["draft", "publish"] {
        let (status, e) = c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": mode }))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{e}");
        assert_eq!(e["error"]["code"], "conflict");
        assert_eq!(e["error"]["conflicts"], json!([{ "path": "schema.schm", "reason": "draft_changed" }]));
    }
    // Nothing was applied, still open.
    assert_eq!(c.draft().await.iter().find(|(p, _)| p == "schema.schm").unwrap().1, other);
    let (_, d) = c.req(bob, "GET", "/proposals/1", None).await;
    assert_eq!(d["status"], "open");
    // The reviewer can see what applying would do.
    let (_, diff) = c.req(cy, "GET", "/proposals/1/diff?against=draft", None).await;
    assert_eq!(diff["files"].as_array().unwrap().len(), 3);

    // overwrite=true applies and replaces the conflicting file; the unrelated draft file stays.
    let (status, p) =
        c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": "draft", "overwrite": true }))).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    let draft = c.draft().await;
    let paths: Vec<&str> = draft.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(paths, vec!["b.schm", "other.schm", "schema.schm"]);
    assert_eq!(draft[2].1, V2);
    assert_eq!(draft[0].1, C1);
    assert_eq!(draft[1].1, B1);
}

#[sqlx::test(migrations = "./migrations")]
async fn draft_changes_to_other_files_do_not_conflict(db: PgPool) {
    let c = Ctx::new(db).await;
    c.rename_proposal().await;
    c.set_draft("b.schm", C1).await;
    c.set_draft("extra.schm", B1).await;
    let cy = Auth::Cookie(&c.cy.cookie);
    let (_, d) = c.req(cy, "GET", "/proposals/1", None).await;
    assert_eq!(d["conflicts"], json!([]));
    assert_eq!(c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await.0, StatusCode::OK);
    let draft = c.draft().await;
    assert_eq!(
        draft,
        vec![
            ("b.schm".into(), C1.into()),
            ("c.schm".into(), C1.into()),
            ("extra.schm".into(), B1.into()),
            ("schema.schm".into(), V2.into())
        ]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn conflict_kinds_for_new_deleted_and_published_files(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = Auth::Cookie(&c.bob.cookie);
    // A new file whose path appears in the draft meanwhile; a deleted file that is deleted in the draft already.
    let body = json!({ "title": "t", "base_revision": 1, "files": [
        { "path": "n.schm", "text": B1 }, { "path": "c.schm", "deleted": true }] });
    c.propose(bob, body).await;
    c.set_draft("n.schm", C1).await;
    let (_, files) = c.ann_req("GET", "/files", None).await;
    let cid = files.as_array().unwrap().iter().find(|f| f["path"] == "c.schm").unwrap()["id"].clone();
    assert_eq!(c.ann_req("DELETE", &format!("/files/{}", s(&cid)), None).await.0, StatusCode::NO_CONTENT);
    let (_, d) = c.req(bob, "GET", "/proposals/1", None).await;
    assert_eq!(
        d["conflicts"],
        json!([{ "path": "c.schm", "reason": "draft_changed" }, { "path": "n.schm", "reason": "draft_changed" }])
    );
    // A proposal for revision 1 on a file that the draft got back to the base but the latest revision differs.
    c.set_draft("b.schm", C1).await;
    c.publish("second").await;
    c.set_draft("b.schm", B1).await;
    let body = json!({ "title": "t2", "base_revision": 1, "files": [{ "path": "b.schm", "text": V1 }] });
    c.propose(bob, body).await;
    let (_, d) = c.req(bob, "GET", "/proposals/2", None).await;
    assert_eq!(d["conflicts"], json!([{ "path": "b.schm", "reason": "published_changed" }]));
    // Closed proposals report no conflicts.
    c.req(bob, "POST", "/proposals/2/withdraw", None).await;
    let (_, d) = c.req(bob, "GET", "/proposals/2", None).await;
    assert_eq!(d["conflicts"], json!([]));
}

#[sqlx::test(migrations = "./migrations")]
async fn comment_anchors_follow_a_rename_applied_by_a_proposal(db: PgPool) {
    let c = Ctx::new(db).await;
    let (_, files) = c.ann_req("GET", "/files", None).await;
    let file = s(&files.as_array().unwrap().iter().find(|f| f["path"] == "schema.schm").unwrap()["id"]).to_owned();
    let body = json!({ "file_id": file, "table": "d.users", "column": "mail", "body": "Why nullable?" });
    let (status, thread) = c.req(Auth::Cookie(&c.bob.cookie), "POST", "/comments", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{thread}");
    c.rename_proposal().await;
    let (status, _) =
        c.req(Auth::Cookie(&c.cy.cookie), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = c.ann_req("GET", "/comments", None).await;
    assert_eq!(list[0]["anchor"], json!({ "table": "d.users", "column": "email" }));
    assert_eq!(list[0]["anchor_status"], "ok");
}

#[sqlx::test(migrations = "./migrations")]
async fn editing_a_proposal(db: PgPool) {
    let c = Ctx::new(db).await;
    let bob = Auth::Cookie(&c.bob.cookie);
    let body = json!({ "title": "t", "base_revision": 1, "files": [
        { "path": "schema.schm", "text": V2, "layout": LAYOUT }, { "path": "new.schm", "text": B1 }] });
    c.propose(bob, body).await;

    // Omitted text or layout keeps the proposal's value; the text changes, the layout stays.
    let edited = "postgres d { table users { id int [pk]\n email text\n age int }\n table orders { id int [pk] } }";
    let (status, p) = c
        .req(
            bob,
            "PUT",
            "/proposals/1",
            Some(json!({ "title": " T2 ", "description": "why",
        "files": [{ "path": "schema.schm", "text": edited }, { "path": "extra.schm", "text": C1 }] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert_eq!((p["title"].as_str(), p["description"].as_str()), (Some("T2"), Some("why")));
    let paths: Vec<&str> = p["files"].as_array().unwrap().iter().map(|f| s(&f["path"])).collect();
    assert_eq!(paths, vec!["extra.schm", "new.schm", "schema.schm"]);
    let (_, f) = c.req(bob, "GET", "/proposals/1/file?path=schema.schm", None).await;
    assert_eq!(
        (f["text"].as_str(), f["layout"].as_str(), f["base_text"].as_str()),
        (Some(edited), Some(LAYOUT), Some(V1))
    );
    assert!(p["updated_at"].as_str() >= p["created_at"].as_str());

    // Revert removes entries; the last one cannot go.
    let (_, p) = c
        .req(
            bob,
            "PUT",
            "/proposals/1",
            Some(
                json!({ "files": [{ "path": "extra.schm", "revert": true }, { "path": "new.schm", "revert": true }] }),
            ),
        )
        .await;
    assert_eq!(p["files"].as_array().unwrap().len(), 1);
    for body in [
        json!({ "files": [{ "path": "schema.schm", "revert": true }] }),
        json!({ "files": [{ "path": "nope.schm", "revert": true }] }),
        json!({ "files": [{ "path": "schema.schm", "revert": true, "text": "x" }] }),
        json!({ "files": [] }),
        json!({ "files": [{ "path": "b.schm", "text": B1 }] }),
        json!({ "files": [{ "path": "schema.schm", "text": V1, "layout": "" }] }),
        json!({}),
        json!({ "title": "" }),
        json!({ "description": "x".repeat(20_001) }),
    ] {
        let (status, e) = c.req(bob, "PUT", "/proposals/1", Some(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}: {e}");
    }
    // A failed edit changed nothing.
    let (_, p) = c.req(bob, "GET", "/proposals/1", None).await;
    assert_eq!((p["files"].as_array().unwrap().len(), p["title"].as_str()), (1, Some("T2")));
    // Deleting through an edit.
    let (_, p) =
        c.req(bob, "PUT", "/proposals/1", Some(json!({ "files": [{ "path": "c.schm", "deleted": true }] }))).await;
    assert_eq!(p["files"][0], json!({ "path": "c.schm", "change": "deleted", "size": null }));
    // Applying uses the edited content.
    c.req(Auth::Cookie(&c.cy.cookie), "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await;
    assert_eq!(c.draft().await.len(), 2);
    assert!(c.draft().await.iter().any(|(p, t)| p == "schema.schm" && t == edited));
}

#[sqlx::test(migrations = "./migrations")]
async fn closed_proposals_are_immutable(db: PgPool) {
    let c = Ctx::new(db).await;
    let (bob, cy) = (Auth::Cookie(&c.bob.cookie), Auth::Cookie(&c.cy.cookie));
    for closer in ["withdraw", "reject", "apply"] {
        c.rename_proposal().await;
        let n = c.req(bob, "GET", "/proposals?status=open", None).await.1[0]["number"].as_i64().unwrap();
        let path = |what: &str| format!("/proposals/{n}/{what}");
        let (who, body) = match closer {
            "withdraw" => (bob, None),
            "reject" => (cy, Some(json!({ "reason": "nope" }))),
            _ => (cy, Some(json!({ "mode": "draft" }))),
        };
        let (status, p) = c.req(who, "POST", &path(closer), body).await;
        assert_eq!(status, StatusCode::OK, "{closer}: {p}");
        assert_eq!(
            p["status"],
            match closer {
                "withdraw" => "withdrawn",
                "reject" => "rejected",
                _ => "applied",
            }
        );
        assert!(p["closed"]["at"].is_string());
        let (status, e) = c.req(cy, "PUT", &format!("/proposals/{n}"), Some(json!({ "title": "x" }))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{closer}: {e}");
        assert_eq!(
            c.req(bob, "PUT", &format!("/proposals/{n}"), Some(json!({ "title": "x" }))).await.0,
            StatusCode::CONFLICT
        );
        for what in ["apply", "reject", "withdraw"] {
            let body = (what == "apply").then(|| json!({ "mode": "draft", "overwrite": true }));
            let who = if what == "withdraw" { bob } else { cy };
            assert_eq!(c.req(who, "POST", &path(what), body).await.0, StatusCode::CONFLICT, "{closer} then {what}");
        }
        // Reading still works and nothing changed.
        let (_, d) = c.req(bob, "GET", &format!("/proposals/{n}"), None).await;
        assert_eq!(d["title"], "Rename mail");
        // Make room for the next round: the applied one changed the draft.
        c.set_draft("schema.schm", V1).await;
    }
    // Rejecting stores the reason.
    let (_, d) = c.req(bob, "GET", "/proposals/2", None).await;
    assert_eq!(d["closed"]["reason"], "nope");
    // A too long reason is a 400 and leaves the proposal open.
    c.set_draft("schema.schm", V1).await;
    c.rename_proposal().await;
    let long = json!({ "reason": "x".repeat(1001) });
    assert_eq!(c.req(cy, "POST", "/proposals/4/reject", Some(long)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(
        c.req(cy, "POST", "/proposals/4/reject", Some(json!({ "reason": "x".repeat(1000) }))).await.0,
        StatusCode::OK
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn numbers_are_per_project(db: PgPool) {
    let c = Ctx::new(db).await;
    c.rename_proposal().await;
    c.rename_proposal().await;
    // Another project starts at 1 again.
    let (_, p) =
        call(&c.app, "POST", "/api/projects", Auth::Cookie(&c.ann.cookie), Some(json!({ "name": "Other" }))).await;
    let pid = s(&p["id"]).to_owned();
    let body = json!({ "title": "t", "base_revision": null, "files": [{ "path": "a.schm", "text": B1 }] });
    let (status, other) =
        call(&c.app, "POST", &format!("/api/projects/{pid}/proposals"), Auth::Cookie(&c.ann.cookie), Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{other}");
    assert_eq!(other["number"], 1);
    let (_, third) = c
        .req(
            Auth::Cookie(&c.bob.cookie),
            "POST",
            "/proposals",
            Some(json!({ "title": "t", "base_revision": 1,
        "files": [{ "path": "schema.schm", "text": V2 }] })),
        )
        .await;
    assert_eq!(third["number"], 3);
    // A proposal of one project is not reachable through another.
    let uri = format!("/api/projects/{pid}/proposals/2");
    assert_eq!(call(&c.app, "GET", &uri, Auth::Cookie(&c.ann.cookie), None).await.0, StatusCode::NOT_FOUND);
    // Withdrawn numbers are not reused.
    c.req(Auth::Cookie(&c.bob.cookie), "POST", "/proposals/3/withdraw", None).await;
    let (_, fourth) = c
        .req(
            Auth::Cookie(&c.bob.cookie),
            "POST",
            "/proposals",
            Some(json!({ "title": "t", "base_revision": 1,
        "files": [{ "path": "schema.schm", "text": V2 }] })),
        )
        .await;
    assert_eq!(fourth["number"], 4);
}

#[sqlx::test(migrations = "./migrations")]
async fn proposals_on_an_empty_project_and_blob_sharing(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let ann = signup(&app, "ann").await;
    let (_, p) = call(&app, "POST", "/api/projects", Auth::Cookie(&ann.cookie), Some(json!({ "name": "P" }))).await;
    let uri = format!("/api/projects/{}/proposals", s(&p["id"]));
    // No revision exists yet: base_revision 1 is unknown, null works.
    let body =
        |base: Value| json!({ "title": "t", "base_revision": base, "files": [{ "path": "schema.schm", "text": V1 }] });
    assert_eq!(
        call(&app, "POST", &uri, Auth::Cookie(&ann.cookie), Some(body(json!(1)))).await.0,
        StatusCode::BAD_REQUEST
    );
    let (status, first) = call(&app, "POST", &uri, Auth::Cookie(&ann.cookie), Some(body(Value::Null))).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    // schema.schm exists in the draft (empty), the proposal adds it relative to the empty base: conflict.
    assert_eq!(first["conflicts"], json!([{ "path": "schema.schm", "reason": "draft_changed" }]));
    let (status, applied) = call(
        &app,
        "POST",
        &format!("{uri}/1/apply"),
        Auth::Cookie(&ann.cookie),
        Some(json!({ "mode": "publish", "overwrite": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{applied}");
    assert_eq!(applied["applied_revision"], 1);
    // The same text twice is stored once.
    call(
        &app,
        "POST",
        &uri,
        Auth::Cookie(&ann.cookie),
        Some(json!({ "title": "u", "base_revision": 1,
        "files": [{ "path": "x.schm", "text": V1 }] })),
    )
    .await;
    let count: i64 =
        sqlx::query_scalar("select count(*) from blobs where content = $1").bind(V1).fetch_one(&db).await.unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn notifications_for_created_applied_and_rejected(db: PgPool) {
    let c = Ctx::new(db).await;
    let (bob, cy) = (Auth::Cookie(&c.bob.cookie), Auth::Cookie(&c.cy.cookie));
    // Drain revision_published noise from setup (ann published, so bob, cy, dee, eve got one).
    c.wait_for(&c.cy, 1).await;

    c.rename_proposal().await;
    // Owners and editors are told about a new proposal, nobody else (not the author, commenters, viewers).
    let ann_items = c.wait_for(&c.ann, 1).await;
    let created = &ann_items[0];
    assert_eq!(created["kind"], "proposal_created");
    assert_eq!((created["proposal_number"].as_i64(), created["excerpt"].as_str()), (Some(1), Some("Rename mail")));
    assert_eq!(created["actor"]["name"], "bob");
    assert_eq!((&created["thread_id"], &created["revision_number"]), (&Value::Null, &Value::Null));
    let cy_items = c.wait_for(&c.cy, 2).await;
    assert_eq!(cy_items[0]["kind"], "proposal_created");
    c.settle().await;
    for who in [&c.bob, &c.dee, &c.eve] {
        let kinds: Vec<String> = c.notifications(who).await.iter().map(|n| s(&n["kind"]).to_owned()).collect();
        assert!(!kinds.contains(&"proposal_created".to_owned()), "{kinds:?}");
    }

    // Applying with publish tells the author (and everybody about the revision).
    let (status, _) = c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": "publish" }))).await;
    assert_eq!(status, StatusCode::OK);
    let bob_items = c.wait_for(&c.bob, 3).await;
    let applied = bob_items.iter().find(|n| n["kind"] == "proposal_applied").expect("proposal_applied");
    assert_eq!((applied["proposal_number"].as_i64(), applied["actor"]["name"].as_str()), (Some(1), Some("cy")));
    assert_eq!(applied["excerpt"], "Rename mail");
    assert!(bob_items.iter().any(|n| n["kind"] == "revision_published"));
    c.settle().await;
    // The actor is not told, other commenters are not told about applied.
    assert!(!c.notifications(&c.cy).await.iter().any(|n| n["kind"] == "proposal_applied"));
    assert!(!c.notifications(&c.eve).await.iter().any(|n| n["kind"] == "proposal_applied"));

    // Rejecting tells the author.
    let body = json!({ "title": "Second", "base_revision": 2, "files": [{ "path": "b.schm", "text": C1 }] });
    c.propose(bob, body).await;
    c.req(cy, "POST", "/proposals/2/reject", Some(json!({ "reason": "no" }))).await;
    let items = c.wait_for(&c.bob, 4).await;
    let rejected = items.iter().find(|n| n["kind"] == "proposal_rejected").expect("proposal_rejected");
    assert_eq!((rejected["proposal_number"].as_i64(), rejected["excerpt"].as_str()), (Some(2), Some("Second")));
    // Withdrawing or editing notifies nobody.
    c.propose(bob, json!({ "title": "Third", "base_revision": 2, "files": [{ "path": "b.schm", "text": C1 }] })).await;
    c.req(bob, "POST", "/proposals/3/withdraw", None).await;
    c.settle().await;
    let ann_kinds: Vec<String> = c.notifications(&c.ann).await.iter().map(|n| s(&n["kind"]).to_owned()).collect();
    assert_eq!(ann_kinds.iter().filter(|k| *k == "proposal_created").count(), 3);
    assert!(!ann_kinds.iter().any(|k| k.starts_with("proposal_a") || k == "proposal_rejected"));
}

#[sqlx::test(migrations = "./migrations")]
async fn an_editor_applying_their_own_proposal_is_not_notified(db: PgPool) {
    let c = Ctx::new(db).await;
    let cy = Auth::Cookie(&c.cy.cookie);
    let body = json!({ "title": "Mine", "base_revision": 1, "files": [{ "path": "schema.schm", "text": V2 }] });
    assert_eq!(c.propose(cy, body).await.0, StatusCode::CREATED);
    assert_eq!(c.req(cy, "POST", "/proposals/1/apply", Some(json!({ "mode": "draft" }))).await.0, StatusCode::OK);
    c.settle().await;
    let kinds: Vec<String> = c.notifications(&c.cy).await.iter().map(|n| s(&n["kind"]).to_owned()).collect();
    assert!(!kinds.iter().any(|k| k.starts_with("proposal")), "{kinds:?}");
}
