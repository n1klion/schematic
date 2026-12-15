//! Projects, files, members and share-link API tests (need Postgres, see `api.rs`).

mod common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{send, test_app};
use serde_json::{Value, json};
use sqlx::PgPool;

/// One request: `who` is a session cookie, `share` an `X-Share-Token`.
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

struct Person {
    cookie: String,
    id: String,
    email: String,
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

/// Creates a project owned by `owner`; returns (project id, id of the first file).
async fn project(app: &Router, owner: &Person) -> (String, String) {
    let (status, p) = call(app, "POST", "/api/projects", Some(&owner.cookie), None, Some(json!({ "name": "P" }))).await;
    assert_eq!(status, StatusCode::CREATED);
    let pid = p["id"].as_str().unwrap().to_owned();
    let (_, files) = call(app, "GET", &format!("/api/projects/{pid}/files"), Some(&owner.cookie), None, None).await;
    (pid, files[0]["id"].as_str().unwrap().to_owned())
}

async fn add_member(app: &Router, pid: &str, owner: &Person, who: &Person, role: &str) {
    let (status, _) = call(
        app,
        "POST",
        &format!("/api/projects/{pid}/members"),
        Some(&owner.cookie),
        None,
        Some(json!({ "email": who.email, "role": role })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
}

async fn share_link(app: &Router, pid: &str, by: &Person, role: &str) -> (String, String) {
    let (status, l) = call(
        app,
        "POST",
        &format!("/api/projects/{pid}/share-links"),
        Some(&by.cookie),
        None,
        Some(json!({ "role": role })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{l}");
    (l["id"].as_str().unwrap().to_owned(), l["token"].as_str().unwrap().to_owned())
}

fn put_body(text: &str, base: i64) -> Option<Value> {
    Some(json!({ "text": text, "base_version": base }))
}

#[sqlx::test(migrations = "./migrations")]
async fn create_list_and_get(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (status, _) = call(&app, "GET", "/api/projects", None, None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, p) = call(
        &app,
        "POST",
        "/api/projects",
        Some(&ann.cookie),
        None,
        Some(json!({ "name": " Shop ", "description": "orders" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!((p["name"].as_str(), p["role"].as_str()), (Some("Shop"), Some("owner")));
    let pid = p["id"].as_str().unwrap();

    let (status, list) = call(&app, "GET", "/api/projects", Some(&ann.cookie), None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);
    let item = &list[0];
    assert_eq!(
        (item["role"].as_str(), item["member_count"].as_i64(), item["file_count"].as_i64()),
        (Some("owner"), Some(1), Some(1))
    );

    let (status, got) = call(&app, "GET", &format!("/api/projects/{pid}"), Some(&ann.cookie), None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((got["description"].as_str(), got["role"].as_str()), (Some("orders"), Some("owner")));

    let (_, files) = call(&app, "GET", &format!("/api/projects/{pid}/files"), Some(&ann.cookie), None, None).await;
    assert_eq!(files[0]["path"], "schema.schm");
    assert_eq!(files[0]["updated_by"], "ann");
    assert!(files[0].get("text").is_none());

    let (status, _) = call(&app, "POST", "/api/projects", Some(&ann.cookie), None, Some(json!({ "name": "  " }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn list_is_sorted_and_does_not_leak(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, bob) = (signup(&app, "ann").await, signup(&app, "bob").await);
    let (p1, _) = project(&app, &ann).await;
    let (_p2, _) = project(&app, &ann).await;
    let (_p3, _) = project(&app, &bob).await;
    // Touching the first project moves it to the top.
    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/projects/{p1}"),
        Some(&ann.cookie),
        None,
        Some(json!({ "name": "Renamed" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = call(&app, "GET", "/api/projects", Some(&ann.cookie), None, None).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(list[0]["id"], p1.as_str());
    let (_, list) = call(&app, "GET", "/api/projects", Some(&bob.cookie), None, None).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn role_matrix(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, vic, cam, ed, out) = (
        signup(&app, "ann").await,
        signup(&app, "vic").await,
        signup(&app, "cam").await,
        signup(&app, "ed").await,
        signup(&app, "out").await,
    );
    let (pid, fid) = project(&app, &ann).await;
    add_member(&app, &pid, &ann, &vic, "viewer").await;
    add_member(&app, &pid, &ann, &cam, "commenter").await;
    add_member(&app, &pid, &ann, &ed, "editor").await;
    let file = format!("/api/projects/{pid}/files/{fid}");

    // Non-member and anonymous see nothing, not even that the project exists.
    for who in [Some(out.cookie.as_str()), None] {
        for (m, uri) in [
            ("GET", format!("/api/projects/{pid}")),
            ("GET", file.clone()),
            ("GET", format!("/api/projects/{pid}/members")),
        ] {
            assert_eq!(call(&app, m, &uri, who, None, None).await.0, StatusCode::NOT_FOUND, "{m} {uri}");
        }
    }
    // Viewers and commenters read but cannot write.
    for p in [&vic, &cam] {
        assert_eq!(call(&app, "GET", &file, Some(&p.cookie), None, None).await.0, StatusCode::OK);
        assert_eq!(
            call(&app, "GET", &format!("/api/projects/{pid}/members"), Some(&p.cookie), None, None).await.0,
            StatusCode::OK
        );
        assert_eq!(call(&app, "PUT", &file, Some(&p.cookie), None, put_body("x", 1)).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&app, "DELETE", &file, Some(&p.cookie), None, None).await.0, StatusCode::FORBIDDEN);
        assert_eq!(
            call(&app, "PATCH", &format!("/api/projects/{pid}"), Some(&p.cookie), None, Some(json!({ "name": "n" })))
                .await
                .0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "GET", &format!("/api/projects/{pid}/share-links"), Some(&p.cookie), None, None).await.0,
            StatusCode::FORBIDDEN
        );
    }
    // Editors write but do not manage members or delete the project.
    assert_eq!(call(&app, "PUT", &file, Some(&ed.cookie), None, put_body("x", 1)).await.0, StatusCode::OK);
    let members = format!("/api/projects/{pid}/members");
    assert_eq!(
        call(&app, "POST", &members, Some(&ed.cookie), None, Some(json!({ "email": out.email, "role": "viewer" })))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(
            &app,
            "PATCH",
            &format!("{members}/{}", vic.id),
            Some(&ed.cookie),
            None,
            Some(json!({ "role": "editor" }))
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", vic.id), Some(&ed.cookie), None, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "DELETE", &format!("/api/projects/{pid}"), Some(&ed.cookie), None, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "GET", &format!("/api/projects/{pid}/share-links"), Some(&ed.cookie), None, None).await.0,
        StatusCode::OK
    );
    let (_, got) = call(&app, "GET", &format!("/api/projects/{pid}"), Some(&cam.cookie), None, None).await;
    assert_eq!(got["role"], "commenter");
}

#[sqlx::test(migrations = "./migrations")]
async fn optimistic_concurrency_and_diagnostics(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let file = format!("/api/projects/{pid}/files/{fid}");

    let good = "postgres main {\n  table users {\n    id bigserial [pk]\n  }\n}\n";
    let (status, r) = call(&app, "PUT", &file, Some(&ann.cookie), None, put_body(good, 1)).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["version"], 2);
    assert_eq!(r["diagnostics"].as_array().unwrap().len(), 0);

    let (status, r) = call(&app, "PUT", &file, Some(&ann.cookie), None, put_body("postgres {", 1)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!((r["error"]["code"].as_str(), r["error"]["current_version"].as_i64()), (Some("conflict"), Some(2)));

    let (status, r) =
        call(&app, "PUT", &file, Some(&ann.cookie), None, put_body("postgres main { table t { id nope } ", 2)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(r["version"], 3);
    let diags = r["diagnostics"].as_array().unwrap();
    assert!(!diags.is_empty());
    assert!(diags[0]["code"].is_string() && diags[0]["line"].is_number() && diags[0]["severity"].is_string());

    let (_, f) = call(&app, "GET", &file, Some(&ann.cookie), None, None).await;
    assert_eq!(f["version"], 3);
    assert_eq!(f["layout"], "");
    assert_eq!(f["diagnostics"], r["diagnostics"]);
    assert_eq!(f["updated_by"], "ann");

    // Saving only the layout keeps the text.
    let layout =
        json!({ "version": 1, "diagrams": { "main": { "tables": { "t": { "x": 1.0, "y": 2.0 } } } } }).to_string();
    let (status, _) =
        call(&app, "PUT", &file, Some(&ann.cookie), None, Some(json!({ "layout": layout, "base_version": 3 }))).await;
    assert_eq!(status, StatusCode::OK);
    let (_, f) = call(&app, "GET", &file, Some(&ann.cookie), None, None).await;
    assert_eq!(
        (f["version"].clone(), f["layout"].as_str(), f["text"].as_str()),
        (json!(4), Some(layout.as_str()), Some("postgres main { table t { id nope } "))
    );

    // Missing base_version is a client error; unknown file is 404.
    let (status, _) = call(&app, "PUT", &file, Some(&ann.cookie), None, Some(json!({ "text": "" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let other = format!("/api/projects/{pid}/files/{}", uuid::Uuid::now_v7());
    assert_eq!(call(&app, "PUT", &other, Some(&ann.cookie), None, put_body("", 1)).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn layout_is_validated(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let file = format!("/api/projects/{pid}/files/{fid}");
    for bad in ["not json", "[1]", r#"{"diagrams": 5}"#] {
        let (status, r) =
            call(&app, "PUT", &file, Some(&ann.cookie), None, Some(json!({ "layout": bad, "base_version": 1 }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        assert_eq!(r["error"]["code"], "bad_request");
    }
    for ok in ["", "{}"] {
        let (_, f) = call(&app, "GET", &file, Some(&ann.cookie), None, None).await;
        let base = f["version"].as_i64().unwrap();
        let (status, _) =
            call(&app, "PUT", &file, Some(&ann.cookie), None, Some(json!({ "layout": ok, "base_version": base })))
                .await;
        assert_eq!(status, StatusCode::OK, "{ok:?}");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn file_paths_create_rename_delete(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let files = format!("/api/projects/{pid}/files");
    for bad in [
        "",
        "a.txt",
        "/a.schm",
        "a.schm/",
        "../a.schm",
        "a/../b.schm",
        "a\\b.schm",
        "a\nb.schm",
        "a//b.schm",
        ".schm",
        &format!("{}.schm", "x".repeat(200)),
    ] {
        let (status, _) = call(&app, "POST", &files, Some(&ann.cookie), None, Some(json!({ "path": bad }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    let (status, f) = call(
        &app,
        "POST",
        &files,
        Some(&ann.cookie),
        None,
        Some(json!({ "path": "dir/orders.schm", "text": "postgres a {}" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{f}");
    assert_eq!(f["version"], 1);
    assert_eq!(
        call(&app, "POST", &files, Some(&ann.cookie), None, Some(json!({ "path": "dir/orders.schm" }))).await.0,
        StatusCode::CONFLICT
    );

    let new_id = f["id"].as_str().unwrap();
    let one = format!("{files}/{new_id}");
    assert_eq!(
        call(&app, "PATCH", &one, Some(&ann.cookie), None, Some(json!({ "path": "schema.schm" }))).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "PATCH", &one, Some(&ann.cookie), None, Some(json!({ "path": "bad" }))).await.0,
        StatusCode::BAD_REQUEST
    );
    let (status, r) = call(&app, "PATCH", &one, Some(&ann.cookie), None, Some(json!({ "path": "orders.schm" }))).await;
    assert_eq!((status, r["path"].as_str()), (StatusCode::OK, Some("orders.schm")));
    let (_, list) = call(&app, "GET", &files, Some(&ann.cookie), None, None).await;
    assert_eq!(
        list.as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect::<Vec<_>>(),
        ["orders.schm", "schema.schm"]
    );

    // Deleting every file, including the last one, is allowed.
    assert_eq!(call(&app, "DELETE", &one, Some(&ann.cookie), None, None).await.0, StatusCode::NO_CONTENT);
    assert_eq!(call(&app, "DELETE", &one, Some(&ann.cookie), None, None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        call(&app, "DELETE", &format!("{files}/{fid}"), Some(&ann.cookie), None, None).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, list) = call(&app, "GET", &files, Some(&ann.cookie), None, None).await;
    assert!(list.as_array().unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn large_text_is_accepted(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let file = format!("/api/projects/{pid}/files/{fid}");
    let text = "// x\n".repeat(3 * 1024 * 1024 / 5);
    assert_eq!(call(&app, "PUT", &file, Some(&ann.cookie), None, put_body(&text, 1)).await.0, StatusCode::OK);
    let too_big = "a".repeat(16 * 1024 * 1024 + 1);
    assert_eq!(
        call(&app, "PUT", &file, Some(&ann.cookie), None, put_body(&too_big, 2)).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn members_lifecycle(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, bob) = (signup(&app, "ann").await, signup(&app, "bob").await);
    let (pid, _) = project(&app, &ann).await;
    let members = format!("/api/projects/{pid}/members");

    let (status, _) =
        call(&app, "POST", &members, Some(&ann.cookie), None, Some(json!({ "email": "ghost@x.io", "role": "viewer" })))
            .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    add_member(&app, &pid, &ann, &bob, "viewer").await;
    let (status, _) =
        call(&app, "POST", &members, Some(&ann.cookie), None, Some(json!({ "email": bob.email, "role": "editor" })))
            .await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (_, list) = call(&app, "GET", &members, Some(&bob.cookie), None, None).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(list[0]["user"]["email"], ann.email.as_str());
    assert_eq!(list[0]["role"], "owner");

    let (status, m) = call(
        &app,
        "PATCH",
        &format!("{members}/{}", bob.id),
        Some(&ann.cookie),
        None,
        Some(json!({ "role": "editor" })),
    )
    .await;
    assert_eq!((status, m["role"].as_str()), (StatusCode::OK, Some("editor")));
    let (_, got) = call(&app, "GET", &format!("/api/projects/{pid}"), Some(&bob.cookie), None, None).await;
    assert_eq!(got["role"], "editor");

    // The last owner cannot be downgraded or removed, not even by themselves.
    assert_eq!(
        call(
            &app,
            "PATCH",
            &format!("{members}/{}", ann.id),
            Some(&ann.cookie),
            None,
            Some(json!({ "role": "editor" }))
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", ann.id), Some(&ann.cookie), None, None).await.0,
        StatusCode::CONFLICT
    );
    // With a second owner, the first can leave.
    assert_eq!(
        call(
            &app,
            "PATCH",
            &format!("{members}/{}", bob.id),
            Some(&ann.cookie),
            None,
            Some(json!({ "role": "owner" }))
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", ann.id), Some(&ann.cookie), None, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        call(&app, "GET", &format!("/api/projects/{pid}"), Some(&ann.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
    // Unknown member.
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", ann.id), Some(&bob.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn a_member_can_leave_but_not_remove_others(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, bob, cy) = (signup(&app, "ann").await, signup(&app, "bob").await, signup(&app, "cy").await);
    let (pid, _) = project(&app, &ann).await;
    add_member(&app, &pid, &ann, &bob, "viewer").await;
    add_member(&app, &pid, &ann, &cy, "viewer").await;
    let members = format!("/api/projects/{pid}/members");
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", cy.id), Some(&bob.cookie), None, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "DELETE", &format!("{members}/{}", bob.id), Some(&bob.cookie), None, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        call(&app, "GET", &format!("/api/projects/{pid}"), Some(&bob.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn share_link_for_anonymous_is_read_only(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let (_, token) = share_link(&app, &pid, &ann, "editor").await;
    let (proj, file) = (format!("/api/projects/{pid}"), format!("/api/projects/{pid}/files/{fid}"));

    assert_eq!(call(&app, "GET", &proj, None, None, None).await.0, StatusCode::NOT_FOUND);
    let (status, p) = call(&app, "GET", &proj, None, Some(&token), None).await;
    assert_eq!((status, p["role"].as_str()), (StatusCode::OK, Some("viewer")));
    assert_eq!(call(&app, "GET", &file, None, Some(&token), None).await.0, StatusCode::OK);
    assert_eq!(call(&app, "GET", &format!("{proj}/files"), None, Some(&token), None).await.0, StatusCode::OK);
    assert_eq!(call(&app, "PUT", &file, None, Some(&token), put_body("x", 1)).await.0, StatusCode::FORBIDDEN);
    assert_eq!(call(&app, "DELETE", &proj, None, Some(&token), None).await.0, StatusCode::FORBIDDEN);
    // A garbage token gives nothing; a token of another project gives nothing here.
    assert_eq!(call(&app, "GET", &proj, None, Some("nope"), None).await.0, StatusCode::NOT_FOUND);
    let (pid2, _) = project(&app, &ann).await;
    assert_eq!(
        call(&app, "GET", &format!("/api/projects/{pid2}"), None, Some(&token), None).await.0,
        StatusCode::NOT_FOUND
    );

    let (status, info) = call(&app, "GET", &format!("/api/share/{token}"), None, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((info["project"]["id"].as_str(), info["role"].as_str()), (Some(pid.as_str()), Some("viewer")));
    assert_eq!(call(&app, "GET", "/api/share/unknown", None, None, None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        call(&app, "POST", &format!("/api/share/{token}/join"), None, None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn share_link_for_signed_in_non_member(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, bob) = (signup(&app, "ann").await, signup(&app, "bob").await);
    let (pid, fid) = project(&app, &ann).await;
    let (_, editor_link) = share_link(&app, &pid, &ann, "editor").await;
    let (_, viewer_link) = share_link(&app, &pid, &ann, "viewer").await;
    let file = format!("/api/projects/{pid}/files/{fid}");

    assert_eq!(
        call(&app, "PUT", &file, Some(&bob.cookie), Some(&viewer_link), put_body("x", 1)).await.0,
        StatusCode::FORBIDDEN
    );
    let (status, r) = call(&app, "PUT", &file, Some(&bob.cookie), Some(&editor_link), put_body("x", 1)).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    let (_, info) = call(&app, "GET", &format!("/api/share/{editor_link}"), Some(&bob.cookie), None, None).await;
    assert_eq!(info["role"], "editor");
    // Not a member yet: the project is not in the list.
    let (_, list) = call(&app, "GET", "/api/projects", Some(&bob.cookie), None, None).await;
    assert!(list.as_array().unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn revoked_and_expired_links_stop_working(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let ann = signup(&app, "ann").await;
    let (pid, _) = project(&app, &ann).await;
    let (id1, t1) = share_link(&app, &pid, &ann, "viewer").await;
    let (id2, t2) = share_link(&app, &pid, &ann, "viewer").await;
    let proj = format!("/api/projects/{pid}");
    assert_eq!(call(&app, "GET", &proj, None, Some(&t1), None).await.0, StatusCode::OK);

    let links = format!("{proj}/share-links");
    assert_eq!(
        call(&app, "DELETE", &format!("{links}/{id1}"), Some(&ann.cookie), None, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(call(&app, "GET", &proj, None, Some(&t1), None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(call(&app, "GET", &format!("/api/share/{t1}"), None, None, None).await.0, StatusCode::NOT_FOUND);

    sqlx::query("update share_links set expires_at = now() - interval '1 minute' where id = $1::uuid")
        .bind(&id2)
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(call(&app, "GET", &proj, None, Some(&t2), None).await.0, StatusCode::NOT_FOUND);

    let (status, list) = call(&app, "GET", &links, Some(&ann.cookie), None, None).await;
    assert_eq!(status, StatusCode::OK);
    let list = list.as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|l| l.get("token").is_none() && l.get("token_hash").is_none()));
    assert_eq!(list.iter().filter(|l| l["revoked"] == true).count(), 1);
    assert_eq!(list[0]["created_by"], "ann");
    assert_eq!(
        call(&app, "DELETE", &format!("{links}/{}", uuid::Uuid::now_v7()), Some(&ann.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn share_link_creation_rules(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, _) = project(&app, &ann).await;
    let links = format!("/api/projects/{pid}/share-links");
    assert_eq!(
        call(&app, "POST", &links, Some(&ann.cookie), None, Some(json!({ "role": "owner" }))).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(&app, "POST", &links, Some(&ann.cookie), None, Some(json!({ "role": "boss" }))).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(&app, "POST", &links, Some(&ann.cookie), None, Some(json!({ "role": "viewer", "expires_in_days": 0 })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let (status, l) =
        call(&app, "POST", &links, Some(&ann.cookie), None, Some(json!({ "role": "commenter", "expires_in_days": 7 })))
            .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(l["url_path"], format!("/s/{}", l["token"].as_str().unwrap()));
    let (_, list) = call(&app, "GET", &links, Some(&ann.cookie), None, None).await;
    assert!(list[0]["expires_at"].is_string());
}

#[sqlx::test(migrations = "./migrations")]
async fn join_adds_membership_and_never_downgrades(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (ann, bob, cy) = (signup(&app, "ann").await, signup(&app, "bob").await, signup(&app, "cy").await);
    let (pid, _) = project(&app, &ann).await;
    let (_, viewer) = share_link(&app, &pid, &ann, "viewer").await;
    let (_, editor) = share_link(&app, &pid, &ann, "editor").await;

    let (status, r) = call(&app, "POST", &format!("/api/share/{viewer}/join"), Some(&bob.cookie), None, None).await;
    assert_eq!(
        (status, r["role"].as_str(), r["project_id"].as_str()),
        (StatusCode::OK, Some("viewer"), Some(pid.as_str()))
    );
    let (_, list) = call(&app, "GET", "/api/projects", Some(&bob.cookie), None, None).await;
    assert_eq!(list[0]["role"], "viewer");
    // A higher link upgrades; a lower one afterwards does not downgrade.
    let (_, r) = call(&app, "POST", &format!("/api/share/{editor}/join"), Some(&bob.cookie), None, None).await;
    assert_eq!(r["role"], "editor");
    let (_, r) = call(&app, "POST", &format!("/api/share/{viewer}/join"), Some(&bob.cookie), None, None).await;
    assert_eq!(r["role"], "editor");
    // An owner joining through a link stays an owner.
    let (_, r) = call(&app, "POST", &format!("/api/share/{viewer}/join"), Some(&ann.cookie), None, None).await;
    assert_eq!(r["role"], "owner");
    // Joining with a bad link fails.
    assert_eq!(call(&app, "POST", "/api/share/zzz/join", Some(&cy.cookie), None, None).await.0, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn soft_deleted_project_is_gone(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, fid) = project(&app, &ann).await;
    let (_, token) = share_link(&app, &pid, &ann, "viewer").await;
    assert_eq!(
        call(&app, "DELETE", &format!("/api/projects/{pid}"), Some(&ann.cookie), None, None).await.0,
        StatusCode::NO_CONTENT
    );
    for uri in [
        format!("/api/projects/{pid}"),
        format!("/api/projects/{pid}/files/{fid}"),
        format!("/api/projects/{pid}/members"),
    ] {
        assert_eq!(call(&app, "GET", &uri, Some(&ann.cookie), None, None).await.0, StatusCode::NOT_FOUND, "{uri}");
    }
    assert_eq!(
        call(&app, "GET", &format!("/api/projects/{pid}"), None, Some(&token), None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(call(&app, "GET", &format!("/api/share/{token}"), None, None, None).await.0, StatusCode::NOT_FOUND);
    let (_, list) = call(&app, "GET", "/api/projects", Some(&ann.cookie), None, None).await;
    assert!(list.as_array().unwrap().is_empty());
    assert_eq!(
        call(&app, "DELETE", &format!("/api/projects/{pid}"), Some(&ann.cookie), None, None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_uuids_are_json_404(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let (pid, _) = project(&app, &ann).await;
    for uri in ["/api/projects/nope", "/api/projects/nope/files", &format!("/api/projects/{pid}/files/nope")] {
        let (status, body) = call(&app, "GET", uri, Some(&ann.cookie), None, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(body["error"]["code"], "not_found", "{uri}");
    }
    let (status, body) =
        call(&app, "DELETE", &format!("/api/projects/{pid}/members/nope"), Some(&ann.cookie), None, None).await;
    assert_eq!((status, body["error"]["code"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));
}

#[sqlx::test(migrations = "./migrations")]
async fn bad_json_is_a_json_400(db: PgPool) {
    let (app, _dir) = test_app(db);
    let ann = signup(&app, "ann").await;
    let req = Request::post("/api/projects")
        .header(header::COOKIE, &ann.cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{"))
        .unwrap();
    let (status, _, body) = send(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["error"]["code"], "bad_request");
}
