//! Comment API tests: threads, replies, permissions, rename following and orphan status (need Postgres).

mod common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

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
    ann: Person,
    bob: Person,
    cy: Person,
}

async fn call(
    app: &Router,
    method: &str,
    uri: &str,
    who: Option<&str>,
    share: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(c) = who {
        req = req.header(header::COOKIE, c);
    }
    if let Some(t) = share {
        req = req.header("x-share-token", t);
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
    /// ann owns the project (file text `V1`), bob is a commenter, cy an editor.
    async fn new(db: PgPool) -> Self {
        let (app, dir) = test_app(db);
        let ann = signup(&app, "ann").await;
        let bob = signup(&app, "bob").await;
        let cy = signup(&app, "cy").await;
        let (_, p) = call(&app, "POST", "/api/projects", Some(&ann.cookie), None, Some(json!({ "name": "P" }))).await;
        let pid = p["id"].as_str().unwrap().to_owned();
        for (who, role) in [(&bob, "commenter"), (&cy, "editor")] {
            let body = json!({ "email": who.email, "role": role });
            let url = format!("/api/projects/{pid}/members");
            assert_eq!(call(&app, "POST", &url, Some(&ann.cookie), None, Some(body)).await.0, StatusCode::CREATED);
        }
        let (_, files) = call(&app, "GET", &format!("/api/projects/{pid}/files"), Some(&ann.cookie), None, None).await;
        let file = files[0]["id"].as_str().unwrap().to_owned();
        let c = Ctx { app, _dir: dir, pid, file, ann, bob, cy };
        c.set_text(V1).await;
        c
    }

    async fn req(&self, who: &Person, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, &format!("/api/projects/{}{path}", self.pid), Some(&who.cookie), None, body).await
    }

    async fn set_text(&self, text: &str) {
        let (_, f) = self.req(&self.ann, "GET", &format!("/files/{}", self.file), None).await;
        let body = json!({ "text": text, "base_version": f["version"] });
        let (status, _) = self.req(&self.ann, "PUT", &format!("/files/{}", self.file), Some(body)).await;
        assert_eq!(status, StatusCode::OK);
    }

    /// A thread by `who` on `table` / `column` of the file.
    async fn thread(&self, who: &Person, table: &str, column: Option<&str>, body: &str) -> Value {
        let b = json!({ "file_id": self.file, "table": table, "column": column, "body": body });
        let (status, t) = self.req(who, "POST", "/comments", Some(b)).await;
        assert_eq!(status, StatusCode::CREATED, "{t}");
        t
    }

    async fn list(&self, query: &str) -> Vec<Value> {
        let (status, l) = self.req(&self.ann, "GET", &format!("/comments{query}"), None).await;
        assert_eq!(status, StatusCode::OK, "{l}");
        l.as_array().unwrap().clone()
    }
}

fn id(v: &Value) -> &str {
    v["id"].as_str().unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn create_on_table_and_column(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", Some("mail"), "  Why nullable?  ").await;
    assert_eq!(t["anchor"], json!({ "table": "d.users", "column": "mail" }));
    assert_eq!(t["anchor_status"], "ok");
    assert_eq!(t["file_path"], "schema.schm");
    assert_eq!(t["created_by"], json!({ "id": c.bob.id, "name": "bob" }));
    assert_eq!(t["resolved_at"], Value::Null);
    assert_eq!(t["comments"][0]["body"], "Why nullable?");
    assert_eq!(t["comments"][0]["deleted"], false);

    // A bare local name is normalized to the table id.
    let t2 = c.thread(&c.bob, "orders", None, "On the table").await;
    assert_eq!(t2["anchor"], json!({ "table": "d.orders", "column": null }));
    assert_eq!(c.list("").await.len(), 2);
    // Newest activity first.
    assert_eq!(id(&c.list("").await[0]), id(&t2));
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_anchor_and_body_are_400(db: PgPool) {
    let c = Ctx::new(db).await;
    let post = |b: Value| async { c.req(&c.bob, "POST", "/comments", Some(b)).await.0 };
    let f = &c.file;
    assert_eq!(post(json!({ "file_id": f, "table": "d.nope", "body": "x" })).await, StatusCode::BAD_REQUEST);
    assert_eq!(
        post(json!({ "file_id": f, "table": "d.users", "column": "nope", "body": "x" })).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(post(json!({ "file_id": f, "table": "d.users", "body": "   " })).await, StatusCode::BAD_REQUEST);
    assert_eq!(
        post(json!({ "file_id": f, "table": "d.users", "body": "x".repeat(10_001) })).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(json!({ "file_id": f, "table": "d.users", "body": "x".repeat(10_000) })).await,
        StatusCode::CREATED
    );
    let other = "019e0000-0000-7000-8000-000000000000";
    assert_eq!(post(json!({ "file_id": other, "table": "d.users", "body": "x" })).await, StatusCode::BAD_REQUEST);
    assert_eq!(post(json!({ "table": "d.users", "body": "x" })).await, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn ambiguous_table_name_is_400(db: PgPool) {
    let c = Ctx::new(db).await;
    c.set_text("postgres a { table t { x int } }\npostgres b { table t { y int } }").await;
    let b = json!({ "file_id": c.file, "table": "t", "body": "x" });
    let (status, e) = c.req(&c.bob, "POST", "/comments", Some(b)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(e["error"]["message"].as_str().unwrap().contains("ambiguous"));
    c.thread(&c.bob, "b.t", Some("y"), "ok").await;
}

#[sqlx::test(migrations = "./migrations")]
async fn replies_and_edit_own_only(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", None, "first").await;
    let base = format!("/comments/{}", id(&t));
    let (status, r) = c.req(&c.ann, "POST", &format!("{base}/replies"), Some(json!({ "body": "reply" }))).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(r["author"]["name"], "ann");
    assert_eq!(
        c.req(&c.ann, "POST", &format!("{base}/replies"), Some(json!({ "body": " " }))).await.0,
        StatusCode::BAD_REQUEST
    );

    let listed = &c.list("").await[0];
    assert_eq!(listed["comments"].as_array().unwrap().len(), 2);
    assert_eq!(listed["comments"][1]["body"], "reply");

    let own = format!("{base}/{}", id(&r));
    let (status, e) = c.req(&c.ann, "PATCH", &own, Some(json!({ "body": "edited" }))).await;
    assert_eq!((status, e["body"].as_str(), e["edited_at"].is_string()), (StatusCode::OK, Some("edited"), true));
    // Not even an editor or the owner edits somebody else's comment.
    let first = format!("{base}/{}", id(&t["comments"][0]));
    for who in [&c.ann, &c.cy] {
        assert_eq!(c.req(who, "PATCH", &first, Some(json!({ "body": "mine now" }))).await.0, StatusCode::FORBIDDEN);
    }
    assert_eq!(c.req(&c.bob, "PATCH", &first, Some(json!({ "body": "" }))).await.0, StatusCode::BAD_REQUEST);
    let unknown = format!("{base}/019e0000-0000-7000-8000-000000000000");
    assert_eq!(c.req(&c.bob, "PATCH", &unknown, Some(json!({ "body": "x" }))).await.0, StatusCode::NOT_FOUND);
    let no_thread = "/comments/019e0000-0000-7000-8000-000000000000/replies";
    assert_eq!(c.req(&c.bob, "POST", no_thread, Some(json!({ "body": "x" }))).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn delete_by_role_and_first_comment_removes_thread(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", None, "first").await;
    let base = format!("/comments/{}", id(&t));
    let first = format!("{base}/{}", id(&t["comments"][0]));
    let (_, r1) = c.req(&c.ann, "POST", &format!("{base}/replies"), Some(json!({ "body": "by ann" }))).await;
    let (_, r2) = c.req(&c.bob, "POST", &format!("{base}/replies"), Some(json!({ "body": "by bob" }))).await;

    // A commenter cannot delete someone else's comment, an author and an editor can.
    assert_eq!(c.req(&c.bob, "DELETE", &format!("{base}/{}", id(&r1)), None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.req(&c.bob, "DELETE", &format!("{base}/{}", id(&r2)), None).await.0, StatusCode::NO_CONTENT);
    assert_eq!(c.req(&c.cy, "DELETE", &format!("{base}/{}", id(&r1)), None).await.0, StatusCode::NO_CONTENT);
    // Deleting twice: gone.
    assert_eq!(c.req(&c.cy, "DELETE", &format!("{base}/{}", id(&r1)), None).await.0, StatusCode::NOT_FOUND);

    // Soft deleted: still in the thread, without body.
    let listed = &c.list("").await[0];
    let comments = listed["comments"].as_array().unwrap();
    assert_eq!(comments.len(), 3);
    assert_eq!((comments[1]["body"].clone(), comments[1]["deleted"].clone()), (Value::Null, json!(true)));
    assert_eq!(comments[0]["deleted"], false);

    // Deleting the last live comment (the first one) removes the thread.
    assert_eq!(c.req(&c.bob, "DELETE", &first, None).await.0, StatusCode::NO_CONTENT);
    assert!(c.list("?status=all").await.is_empty());
    assert_eq!(
        c.req(&c.bob, "POST", &format!("{base}/replies"), Some(json!({ "body": "x" }))).await.0,
        StatusCode::NOT_FOUND
    );

    // With other live comments the first one is only soft-deleted.
    let t = c.thread(&c.bob, "d.users", None, "again").await;
    let base = format!("/comments/{}", id(&t));
    c.req(&c.ann, "POST", &format!("{base}/replies"), Some(json!({ "body": "live" }))).await;
    assert_eq!(
        c.req(&c.bob, "DELETE", &format!("{base}/{}", id(&t["comments"][0])), None).await.0,
        StatusCode::NO_CONTENT
    );
    let listed = c.list("").await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["comments"][0]["body"], Value::Null);
}

#[sqlx::test(migrations = "./migrations")]
async fn resolve_reopen_permissions_and_filter(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", None, "q").await;
    let t2 = c.thread(&c.cy, "d.orders", None, "q2").await;
    let base = format!("/comments/{}", id(&t));

    // A commenter who did not create the thread cannot resolve it; the creator and editors can.
    assert_eq!(c.req(&c.bob, "POST", &format!("/comments/{}/resolve", id(&t2)), None).await.0, StatusCode::FORBIDDEN);
    let (status, r) = c.req(&c.bob, "POST", &format!("{base}/resolve"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(r["resolved_at"].is_string());
    assert_eq!(r["resolved_by"]["name"], "bob");

    assert_eq!(c.list("").await.len(), 1);
    assert_eq!(c.list("?status=resolved").await.len(), 1);
    assert_eq!(c.list("?status=all").await.len(), 2);
    assert_eq!(c.req(&c.ann, "GET", "/comments?status=bogus", None).await.0, StatusCode::BAD_REQUEST);

    // A reply does not reopen.
    c.req(&c.ann, "POST", &format!("{base}/replies"), Some(json!({ "body": "late" }))).await;
    assert_eq!(c.list("?status=resolved").await[0]["comments"].as_array().unwrap().len(), 2);

    // Reopening: other commenters cannot, an editor can.
    let other = signup_commenter(&c).await;
    assert_eq!(c.req(&other, "POST", &format!("{base}/reopen"), None).await.0, StatusCode::FORBIDDEN);
    let (status, r) = c.req(&c.cy, "POST", &format!("{base}/reopen"), None).await;
    assert_eq!((status, r["resolved_at"].clone()), (StatusCode::OK, Value::Null));
    assert_eq!(c.list("").await.len(), 2);
    // Editors resolve other people's threads.
    assert_eq!(c.req(&c.cy, "POST", &format!("{base}/resolve"), None).await.0, StatusCode::OK);
}

async fn signup_commenter(c: &Ctx) -> Person {
    let p = signup(&c.app, "dee").await;
    let body = json!({ "email": p.email, "role": "commenter" });
    c.req(&c.ann, "POST", "/members", Some(body)).await;
    p
}

#[sqlx::test(migrations = "./migrations")]
async fn viewers_and_anonymous_only_read(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", None, "hello").await;
    let body = json!({ "email": "vic@x.io", "role": "viewer" });
    let vic = signup(&c.app, "vic").await;
    c.req(&c.ann, "POST", "/members", Some(body)).await;

    let (_, link) = c.req(&c.ann, "POST", "/share-links", Some(json!({ "role": "editor" }))).await;
    let token = link["token"].as_str().unwrap();
    let url = format!("/api/projects/{}/comments", c.pid);

    // Anonymous through a share link (capped at viewer): read yes, write no.
    let (status, list) = call(&c.app, "GET", &url, None, Some(token), None).await;
    assert_eq!((status, list.as_array().map(Vec::len)), (StatusCode::OK, Some(1)));
    let (status, _) = call(&c.app, "GET", &format!("{url}/counts"), None, Some(token), None).await;
    assert_eq!(status, StatusCode::OK);
    let new = json!({ "file_id": c.file, "table": "d.users", "body": "x" });
    assert_eq!(call(&c.app, "POST", &url, None, Some(token), Some(new.clone())).await.0, StatusCode::FORBIDDEN);
    let reply = format!("{url}/{}/replies", id(&t));
    assert_eq!(
        call(&c.app, "POST", &reply, None, Some(token), Some(json!({ "body": "x" }))).await.0,
        StatusCode::FORBIDDEN
    );
    let del = format!("{url}/{}/{}", id(&t), id(&t["comments"][0]));
    assert_eq!(call(&c.app, "DELETE", &del, None, Some(token), None).await.0, StatusCode::FORBIDDEN);
    // No access at all is a 404 and not a hint.
    assert_eq!(call(&c.app, "GET", &url, None, None, None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(call(&c.app, "POST", &url, None, None, Some(new.clone())).await.0, StatusCode::NOT_FOUND);

    // A viewer member reads but does not write.
    assert_eq!(call(&c.app, "GET", &url, Some(&vic.cookie), None, None).await.0, StatusCode::OK);
    assert_eq!(call(&c.app, "POST", &url, Some(&vic.cookie), None, Some(new)).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        call(&c.app, "POST", &format!("{url}/{}/resolve", id(&t)), Some(&vic.cookie), None, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(c.list("").await.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn column_rename_moves_the_thread(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", Some("mail"), "rename me").await;
    let on_id = c.thread(&c.bob, "d.users", Some("id"), "stays").await;
    c.set_text("postgres d { table users { id int [pk]\n email text }\n table orders { id int [pk] } }").await;
    let list = c.list("").await;
    let moved = list.iter().find(|x| id(x) == id(&t)).unwrap();
    assert_eq!(moved["anchor"], json!({ "table": "d.users", "column": "email" }));
    assert_eq!(moved["anchor_status"], "ok");
    let same = list.iter().find(|x| id(x) == id(&on_id)).unwrap();
    assert_eq!(same["anchor"], json!({ "table": "d.users", "column": "id" }));
}

#[sqlx::test(migrations = "./migrations")]
async fn table_rename_moves_all_its_threads(db: PgPool) {
    let c = Ctx::new(db).await;
    let on_table = c.thread(&c.bob, "d.users", None, "t").await;
    let on_col = c.thread(&c.bob, "d.users", Some("mail"), "c").await;
    let elsewhere = c.thread(&c.bob, "d.orders", None, "o").await;
    c.set_text("postgres d { table accounts { id int [pk]\n mail text }\n table orders { id int [pk] } }").await;
    let list = c.list("").await;
    let anchor = |t: &Value| list.iter().find(|x| id(x) == id(t)).unwrap()["anchor"].clone();
    assert_eq!(anchor(&on_table), json!({ "table": "d.accounts", "column": null }));
    assert_eq!(anchor(&on_col), json!({ "table": "d.accounts", "column": "mail" }));
    assert_eq!(anchor(&elsewhere), json!({ "table": "d.orders", "column": null }));
    assert!(list.iter().all(|x| x["anchor_status"] == "ok"));

    // Renamed one after the other (the diff does not pair a table that also changed columns): the column
    // thread follows the second rename too.
    c.set_text("postgres d { table accounts { id int [pk]\n email text }\n table orders { id int [pk] } }").await;
    c.set_text("postgres d { table people { id int [pk]\n email text }\n table orders { id int [pk] } }").await;
    let list = c.list("").await;
    let moved = list.iter().find(|x| id(x) == id(&on_col)).unwrap();
    assert_eq!(moved["anchor"], json!({ "table": "d.people", "column": "email" }));
    assert_eq!(moved["anchor_status"], "ok");
}

#[sqlx::test(migrations = "./migrations")]
async fn orphans_stay_listed_with_their_status(db: PgPool) {
    let c = Ctx::new(db).await;
    let col = c.thread(&c.bob, "d.users", Some("mail"), "col").await;
    let table = c.thread(&c.bob, "d.orders", None, "table").await;
    c.set_text("postgres d { table users { id int [pk] } }").await;
    let list = c.list("").await;
    assert_eq!(list.len(), 2);
    let status = |t: &Value| list.iter().find(|x| id(x) == id(t)).unwrap()["anchor_status"].clone();
    assert_eq!((status(&col), status(&table)), (json!("missing_column"), json!("missing_table")));
    assert_eq!(c.list("?anchor_status=missing_column").await.len(), 1);
    assert_eq!(c.list("?anchor_status=ok").await.len(), 0);
    assert_eq!(c.req(&c.ann, "GET", "/comments?anchor_status=x", None).await.0, StatusCode::BAD_REQUEST);

    // A file rename updates file_path, deleting the file keeps the path and reports missing_file.
    let path = format!("/files/{}", c.file);
    c.req(&c.ann, "PATCH", &path, Some(json!({ "path": "renamed.schm" }))).await;
    assert_eq!(c.list("").await[0]["file_path"], "renamed.schm");
    assert_eq!(c.req(&c.ann, "DELETE", &path, None).await.0, StatusCode::NO_CONTENT);
    let list = c.list("").await;
    assert_eq!(list.len(), 2);
    for t in &list {
        assert_eq!(t["anchor_status"], "missing_file");
        assert_eq!(t["file_path"], "renamed.schm");
        assert_eq!(t["file_id"], Value::Null);
    }
    assert_eq!(c.list("?anchor_status=missing_file").await.len(), 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn counts_open_threads_per_anchor(db: PgPool) {
    let c = Ctx::new(db).await;
    c.thread(&c.bob, "d.users", Some("mail"), "1").await;
    c.thread(&c.cy, "d.users", Some("mail"), "2").await;
    let done = c.thread(&c.bob, "d.users", Some("mail"), "3").await;
    c.thread(&c.bob, "d.orders", None, "4").await;
    c.req(&c.bob, "POST", &format!("/comments/{}/resolve", id(&done)), None).await;

    let (status, counts) = c.req(&c.ann, "GET", &format!("/comments/counts?file_id={}", c.file), None).await;
    assert_eq!(status, StatusCode::OK);
    let simple: Vec<(String, Value, i64)> = counts
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["table"].as_str().unwrap().to_owned(), x["column"].clone(), x["open"].as_i64().unwrap()))
        .collect();
    assert_eq!(simple, vec![("d.orders".into(), Value::Null, 1), ("d.users".into(), json!("mail"), 2)]);
    let other = "019e0000-0000-7000-8000-000000000000";
    let (_, none) = c.req(&c.ann, "GET", &format!("/comments/counts?file_id={other}"), None).await;
    assert_eq!(none, json!([]));
}

#[sqlx::test(migrations = "./migrations")]
async fn threads_of_other_projects_are_not_reachable(db: PgPool) {
    let c = Ctx::new(db).await;
    let t = c.thread(&c.bob, "d.users", None, "x").await;
    let (_, p) = call(&c.app, "POST", "/api/projects", Some(&c.ann.cookie), None, Some(json!({ "name": "Q" }))).await;
    let other = p["id"].as_str().unwrap();
    let url = format!("/api/projects/{other}/comments/{}", id(&t));
    assert_eq!(
        call(&c.app, "POST", &format!("{url}/replies"), Some(&c.ann.cookie), None, Some(json!({ "body": "x" })))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call(&c.app, "POST", &format!("{url}/resolve"), Some(&c.ann.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call(&c.app, "DELETE", &format!("{url}/{}", id(&t["comments"][0])), Some(&c.ann.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
}
