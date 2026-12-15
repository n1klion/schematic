//! Revision API tests: publish, history, diff, restore (need Postgres, see `api.rs`).

mod common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

async fn call(app: &Router, method: &str, uri: &str, who: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header(header::COOKIE, who);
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

async fn signup(app: &Router, name: &str) -> (String, String) {
    let req = Request::post("/api/auth/signup")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "email": format!("{name}@x.io"), "name": name, "password": "correct horse" }).to_string(),
        ))
        .unwrap();
    let (status, headers, _) = send(app, req).await;
    assert_eq!(status, StatusCode::CREATED);
    (headers[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_owned(), format!("{name}@x.io"))
}

struct Ctx {
    app: Router,
    _dir: tempfile::TempDir,
    owner: String,
    pid: String,
    first: String,
}

impl Ctx {
    async fn new(db: PgPool) -> Self {
        let (app, dir) = test_app(db);
        let (owner, _) = signup(&app, "ann").await;
        let (_, p) = call(&app, "POST", "/api/projects", &owner, Some(json!({ "name": "P" }))).await;
        let pid = p["id"].as_str().unwrap().to_owned();
        let (_, files) = call(&app, "GET", &format!("/api/projects/{pid}/files"), &owner, None).await;
        let first = files[0]["id"].as_str().unwrap().to_owned();
        Ctx { app, _dir: dir, owner, pid, first }
    }

    async fn req(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, method, &format!("/api/projects/{}{path}", self.pid), &self.owner, body).await
    }

    async fn publish(&self, message: &str) -> (StatusCode, Value) {
        self.req("POST", "/revisions", Some(json!({ "message": message }))).await
    }

    /// Sets text of the first file.
    async fn edit(&self, text: &str) {
        let (_, f) = self.req("GET", &format!("/files/{}", self.first), None).await;
        let (status, _) = self
            .req("PUT", &format!("/files/{}", self.first), Some(json!({ "text": text, "base_version": f["version"] })))
            .await;
        assert_eq!(status, StatusCode::OK);
    }

    async fn add_file(&self, path: &str, text: &str) -> String {
        let (status, f) = self.req("POST", "/files", Some(json!({ "path": path, "text": text }))).await;
        assert_eq!(status, StatusCode::CREATED);
        f["id"].as_str().unwrap().to_owned()
    }

    async fn project(&self) -> Value {
        self.req("GET", "", None).await.1
    }
}

const V1: &str = "postgres d { table users { id int [pk]\n mail text [not null] } }";
const V2: &str = "postgres d { table users { id int [pk]\n email text [not null] } }";

#[sqlx::test(migrations = "./migrations")]
async fn publish_snapshots_and_numbers(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    let (status, r1) = c.publish("  first  ").await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!((r1["number"].as_i64(), r1["message"].as_str()), (Some(1), Some("first")));
    assert_eq!(r1["created_by"]["name"], "ann");
    assert_eq!(r1["summary"], json!({ "added": 1, "removed": 0, "changed": 0 }));

    c.edit(V2).await;
    c.add_file("b.schm", "postgres e { table t { x int } }").await;
    let (_, r2) = c.publish("second").await;
    assert_eq!(r2["number"], 2);
    assert_eq!(r2["summary"], json!({ "added": 1, "removed": 0, "changed": 1 }));

    // Revision 1 is unchanged by later edits.
    let (_, detail) = c.req("GET", "/revisions/1", None).await;
    assert_eq!(detail["files"], json!([{ "path": "schema.schm", "size": V1.len() }]));
    let (_, list) = c.req("GET", "/revisions", None).await;
    let numbers: Vec<i64> = list.as_array().unwrap().iter().map(|r| r["number"].as_i64().unwrap()).collect();
    assert_eq!(numbers, vec![2, 1]);

    for bad in ["", "   ", &"x".repeat(501)] {
        c.edit("postgres d { table z { a int } }").await;
        assert_eq!(c.publish(bad).await.0, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    assert_eq!(c.req("GET", "/revisions/3", None).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn nothing_to_publish_is_409(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    assert_eq!(c.publish("one").await.0, StatusCode::CREATED);
    let (status, body) = c.publish("again").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["message"], "nothing to publish");
    // A layout-only change is a change.
    let (_, f) = c.req("GET", &format!("/files/{}", c.first), None).await;
    c.req("PUT", &format!("/files/{}", c.first), Some(json!({ "layout": "{}", "base_version": f["version"] }))).await;
    assert_eq!(c.publish("layout").await.0, StatusCode::CREATED);
}

#[sqlx::test(migrations = "./migrations")]
async fn blobs_are_deduplicated(db: PgPool) {
    let c = Ctx::new(db.clone()).await;
    c.edit(V1).await;
    c.add_file("b.schm", "postgres e { table t { x int } }").await;
    c.publish("one").await;
    let count = |what: &'static str| {
        let db = db.clone();
        async move { sqlx::query_scalar::<_, i64>(what).fetch_one(&db).await.unwrap() }
    };
    let blobs = count("select count(*) from blobs").await; // two texts and the shared empty layout
    assert_eq!(blobs, 3);
    c.edit(V2).await;
    c.publish("two").await;
    assert_eq!(count("select count(*) from blobs").await, blobs + 1);
    assert_eq!(count("select count(*) from revision_files").await, 4);
}

#[sqlx::test(migrations = "./migrations")]
async fn viewer_reads_but_cannot_write(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    c.publish("one").await;
    let (viewer, email) = signup(&c.app, "vic").await;
    c.req("POST", "/members", Some(json!({ "email": email, "role": "viewer" }))).await;
    let uri = |p: &str| format!("/api/projects/{}{p}", c.pid);
    for p in ["/revisions", "/revisions/1", "/revisions/1/file?path=schema.schm", "/revisions/1/diff"] {
        assert_eq!(call(&c.app, "GET", &uri(p), &viewer, None).await.0, StatusCode::OK, "{p}");
    }
    let (status, _) = call(&c.app, "POST", &uri("/revisions"), &viewer, Some(json!({ "message": "x" }))).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(call(&c.app, "POST", &uri("/revisions/1/restore"), &viewer, None).await.0, StatusCode::FORBIDDEN);
    // Strangers see nothing.
    let (stranger, _) = signup(&c.app, "sam").await;
    assert_eq!(call(&c.app, "GET", &uri("/revisions"), &stranger, None).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn read_a_file_of_a_revision(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    c.publish("one").await;
    c.edit(V2).await;
    let (status, f) = c.req("GET", "/revisions/1/file?path=schema.schm", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (f["text"].as_str(), f["layout"].as_str(), f["path"].as_str()),
        (Some(V1), Some(""), Some("schema.schm"))
    );
    assert_eq!(f["diagnostics"], json!([]));
    assert_eq!(c.req("GET", "/revisions/1/file?path=nope.schm", None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(c.req("GET", "/revisions/1/file", None).await.0, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn diffs(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    let (_, r) = c.publish("one").await;
    assert_eq!(r["number"], 1);
    // Revision 1 against "previous" is against nothing: everything is added.
    let (_, d) = c.req("GET", "/revisions/1/diff", None).await;
    assert_eq!(d["files"][0]["status"], "added");
    assert_eq!(d["files"][0]["changes"][1]["display"], "+ table d.users");

    c.edit(V2).await;
    c.add_file("b.schm", "postgres e { table t { x int } }").await;
    c.publish("two").await;
    let (_, d) = c.req("GET", "/revisions/2/diff?against=previous", None).await;
    let files = d["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!((files[0]["path"].as_str(), files[0]["status"].as_str()), (Some("b.schm"), Some("added")));
    assert_eq!(files[1]["status"], "changed");
    assert_eq!(files[1]["layout_changed"], false);
    assert_eq!(files[1]["changes"][0]["display"], "→ column d.users.mail → d.users.email");
    assert_eq!(files[1]["changes"][0]["kind"], "renamed");

    // Against an explicit older number: same result for 2 vs 1.
    let (_, d2) = c.req("GET", "/revisions/2/diff?against=1", None).await;
    assert_eq!(d, d2);
    // Against the draft: identical now, so nothing is listed; after an edit it is the reverse of the edit.
    let (_, same) = c.req("GET", "/revisions/2/diff?against=draft", None).await;
    assert_eq!(same["files"], json!([]));
    c.edit("postgres d { table users { id int [pk]\n email text [not null]\n extra int } }").await;
    let (_, d) = c.req("GET", "/revisions/2/diff?against=draft", None).await;
    assert_eq!(d["files"][0]["changes"][0]["display"], "- column d.users.extra");
    // Removed files and bad parameters.
    let (_, d) = c.req("GET", "/revisions/1/diff?against=2", None).await;
    assert_eq!(d["files"][0]["status"], "removed");
    assert_eq!(c.req("GET", "/revisions/1/diff?against=9", None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(c.req("GET", "/revisions/1/diff?against=zzz", None).await.0, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn restore_replaces_the_draft(db: PgPool) {
    let c = Ctx::new(db).await;
    c.edit(V1).await;
    let keep = c.add_file("keep.schm", "postgres k { table t { x int } }").await;
    let gone = c.add_file("gone.schm", "postgres g { table t { x int } }").await;
    c.publish("one").await;
    let version = |files: &Value, path: &str| {
        files.as_array().unwrap().iter().find(|f| f["path"] == path).map(|f| f["version"].as_i64().unwrap())
    };
    let (_, before) = c.req("GET", "/files", None).await;
    let main_version = version(&before, "schema.schm").unwrap();

    c.edit(V2).await;
    c.req("DELETE", &format!("/files/{gone}"), None).await;
    c.add_file("new.schm", "postgres n { table t { x int } }").await;
    assert!(c.project().await["has_unpublished_changes"].as_bool().unwrap());

    let (status, files) = c.req("POST", "/revisions/1/restore", None).await;
    assert_eq!(status, StatusCode::OK);
    let paths: Vec<&str> = files.as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["gone.schm", "keep.schm", "schema.schm"]);
    // The edited file: one version for the edit, one for the restore; the untouched one stays.
    assert_eq!(version(&files, "schema.schm"), Some(main_version + 2));
    assert_eq!(version(&files, "keep.schm"), version(&before, "keep.schm"));
    let (_, f) = c.req("GET", &format!("/files/{keep}"), None).await;
    assert_eq!(f["text"], "postgres k { table t { x int } }");
    let (_, f) = c.req("GET", &format!("/files/{}", c.first), None).await;
    assert_eq!(f["text"], V1);
    // Restore creates no revision and leaves the draft equal to revision 1.
    let (_, list) = c.req("GET", "/revisions", None).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(c.project().await["has_unpublished_changes"], false);
    assert_eq!(c.req("POST", "/revisions/7/restore", None).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn unpublished_changes_flag(db: PgPool) {
    let c = Ctx::new(db).await;
    let p = c.project().await;
    assert_eq!((p["latest_revision"].is_null(), p["has_unpublished_changes"].as_bool()), (true, Some(false)));
    c.edit(V1).await;
    assert_eq!(c.project().await["has_unpublished_changes"], true);
    c.publish("one").await;
    let p = c.project().await;
    assert_eq!((p["latest_revision"].as_i64(), p["has_unpublished_changes"].as_bool()), (Some(1), Some(false)));
    c.edit(V2).await;
    assert_eq!(c.project().await["has_unpublished_changes"], true);
    c.edit(V1).await; // back to the published text
    assert_eq!(c.project().await["has_unpublished_changes"], false);
    let id = c.add_file("b.schm", "").await;
    assert_eq!(c.project().await["has_unpublished_changes"], true); // a new path, even if empty
    c.req("DELETE", &format!("/files/{id}"), None).await;
    assert_eq!(c.project().await["has_unpublished_changes"], false);
}

#[sqlx::test(migrations = "./migrations")]
async fn pagination(db: PgPool) {
    let c = Ctx::new(db).await;
    for i in 1..=5 {
        c.edit(&format!("postgres d {{ table t{i} {{ x int }} }}")).await;
        assert_eq!(c.publish(&format!("r{i}")).await.0, StatusCode::CREATED);
    }
    let nums = |v: &Value| v.as_array().unwrap().iter().map(|r| r["number"].as_i64().unwrap()).collect::<Vec<_>>();
    let (_, page) = c.req("GET", "/revisions?limit=2", None).await;
    assert_eq!(nums(&page), vec![5, 4]);
    let (_, page) = c.req("GET", "/revisions?before=4&limit=2", None).await;
    assert_eq!(nums(&page), vec![3, 2]);
    let (_, page) = c.req("GET", "/revisions?before=2&limit=2", None).await;
    assert_eq!(nums(&page), vec![1]);
    assert_eq!(c.req("GET", "/revisions?limit=0", None).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(c.req("GET", "/revisions?limit=201", None).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(c.req("GET", "/revisions?before=x", None).await.0, StatusCode::BAD_REQUEST);
    let (_, all) = c.req("GET", "/revisions", None).await;
    assert_eq!(all.as_array().unwrap().len(), 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn concurrent_publishes_get_distinct_numbers(db: PgPool) {
    let c = Ctx::new(db).await;
    for round in 1..=3 {
        c.edit(&format!("postgres d {{ table t{round} {{ x int }} }}")).await;
        let publish = || {
            let (app, who, uri) = (c.app.clone(), c.owner.clone(), format!("/api/projects/{}/revisions", c.pid));
            tokio::spawn(async move { call(&app, "POST", &uri, &who, Some(json!({ "message": "m" }))).await })
        };
        let (a, b) = (publish(), publish());
        let mut statuses = [a.await.unwrap().0, b.await.unwrap().0];
        statuses.sort();
        // One wins; the other sees the winner's snapshot and has nothing left to publish.
        assert_eq!(statuses, [StatusCode::CREATED, StatusCode::CONFLICT], "round {round}");
    }
    let (_, list) = c.req("GET", "/revisions", None).await;
    let nums: Vec<i64> = list.as_array().unwrap().iter().map(|r| r["number"].as_i64().unwrap()).collect();
    assert_eq!(nums, vec![3, 2, 1]);
}
