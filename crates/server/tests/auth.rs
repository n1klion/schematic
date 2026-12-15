//! Auth API tests (need Postgres, see `api.rs`).

mod common;

use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use common::{get, send, test_app, test_app_with};
use serde_json::{Value, json};
use sqlx::PgPool;

fn post(uri: &str, body: Value, cookie: Option<&str>) -> Request<Body> {
    let mut req = Request::post(uri).header(header::CONTENT_TYPE, "application/json");
    if let Some(cookie) = cookie {
        req = req.header(header::COOKIE, cookie);
    }
    req.body(Body::from(body.to_string())).unwrap()
}

fn signup_body(email: &str) -> Value {
    json!({ "email": email, "name": "Ann", "password": "correct horse" })
}

/// `name=value` of the session cookie in `Set-Cookie`.
fn session_cookie(headers: &HeaderMap) -> String {
    let value = headers[header::SET_COOKIE].to_str().unwrap();
    value.split(';').next().unwrap().to_owned()
}

async fn me(app: &axum::Router, cookie: &str) -> (StatusCode, Value) {
    let req = Request::get("/api/auth/me").header(header::COOKIE, cookie).body(Body::empty()).unwrap();
    let (status, _, body) = send(app, req).await;
    (status, serde_json::from_str(&body).unwrap_or(Value::Null))
}

fn json_of(body: &str) -> Value {
    serde_json::from_str(body).unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn signup_sets_a_cookie_that_authenticates(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, headers, body) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    assert_eq!(status, StatusCode::CREATED);
    let set_cookie = headers[header::SET_COOKIE].to_str().unwrap();
    assert!(set_cookie.starts_with("schematic_session="), "{set_cookie}");
    for attr in ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"] {
        assert!(set_cookie.contains(attr), "{attr} missing in {set_cookie}");
    }
    assert!(!set_cookie.contains("Secure"));
    let user = &json_of(&body)["user"];
    assert_eq!((user["email"].as_str(), user["name"].as_str()), (Some("a@x.io"), Some("Ann")));
    assert!(user["id"].is_string() && user["created_at"].is_string());

    let (status, me_json) = me(&app, &session_cookie(&headers)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me_json["user"]["id"], user["id"]);
}

#[sqlx::test(migrations = "./migrations")]
async fn cookie_is_secure_when_configured(db: PgPool) {
    let (app, _dir) = test_app_with(db, |c| c.cookie_secure = true);
    let (_, headers, _) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    assert!(headers[header::SET_COOKIE].to_str().unwrap().ends_with("; Secure"));
}

#[sqlx::test(migrations = "./migrations")]
async fn me_without_a_session_is_401(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (status, _, body) = get(&app, "/api/auth/me").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json_of(&body)["error"]["code"], "unauthorized");
    assert_eq!(me(&app, "schematic_session=garbage").await.0, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn duplicate_email_is_a_conflict_ignoring_case(db: PgPool) {
    let (app, _dir) = test_app(db);
    assert_eq!(send(&app, post("/api/auth/signup", signup_body("A@x.io"), None)).await.0, StatusCode::CREATED);
    let (status, _, body) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(json_of(&body)["error"]["code"], "conflict");
}

#[sqlx::test(migrations = "./migrations")]
async fn login_checks_the_password_and_ignores_email_case(db: PgPool) {
    let (app, _dir) = test_app(db);
    send(&app, post("/api/auth/signup", signup_body("Ann@x.io"), None)).await;

    let wrong = json!({ "email": "ann@x.io", "password": "wrong password" });
    let unknown = json!({ "email": "nobody@x.io", "password": "correct horse" });
    let (s1, h1, b1) = send(&app, post("/api/auth/login", wrong, None)).await;
    let (s2, _, b2) = send(&app, post("/api/auth/login", unknown, None)).await;
    assert_eq!((s1, s2), (StatusCode::UNAUTHORIZED, StatusCode::UNAUTHORIZED));
    assert_eq!(b1, b2);
    assert_eq!(json_of(&b1)["error"]["message"], "invalid email or password");
    assert!(h1.get(header::SET_COOKIE).is_none());

    let ok = json!({ "email": "ANN@x.io", "password": "correct horse" });
    let (status, headers, body) = send(&app, post("/api/auth/login", ok, None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_of(&body)["user"]["email"], "Ann@x.io");
    assert_eq!(me(&app, &session_cookie(&headers)).await.0, StatusCode::OK);
}

#[sqlx::test(migrations = "./migrations")]
async fn logout_invalidates_the_session(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let (_, headers, _) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    let cookie = session_cookie(&headers);

    let (status, headers, _) = send(&app, post("/api/auth/logout", json!({}), Some(&cookie))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(headers[header::SET_COOKIE].to_str().unwrap().contains("Max-Age=0"));
    assert_eq!(me(&app, &cookie).await.0, StatusCode::UNAUTHORIZED);
    let left: i64 = sqlx::query_scalar("select count(*) from sessions").fetch_one(&db).await.unwrap();
    assert_eq!(left, 0);

    // Works without a session too.
    let (status, _, _) = send(&app, Request::post("/api/auth/logout").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[sqlx::test(migrations = "./migrations")]
async fn expired_sessions_are_rejected_and_cleaned_up_on_login(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let (_, headers, _) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    let cookie = session_cookie(&headers);
    sqlx::query("update sessions set expires_at = now() - interval '1 minute'").execute(&db).await.unwrap();
    assert_eq!(me(&app, &cookie).await.0, StatusCode::UNAUTHORIZED);

    let login = json!({ "email": "a@x.io", "password": "correct horse" });
    assert_eq!(send(&app, post("/api/auth/login", login, None)).await.0, StatusCode::OK);
    let left: i64 = sqlx::query_scalar("select count(*) from sessions").fetch_one(&db).await.unwrap();
    assert_eq!(left, 1, "the expired session is deleted, the new one stays");
}

#[sqlx::test(migrations = "./migrations")]
async fn expiry_slides_when_the_session_was_idle_for_an_hour(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let (_, headers, _) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    let cookie = session_cookie(&headers);
    sqlx::query("update sessions set last_seen_at = now() - interval '2 hours', expires_at = now() + interval '1 day'")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(me(&app, &cookie).await.0, StatusCode::OK);
    let days: bool = sqlx::query_scalar("select expires_at > now() + interval '29 days' from sessions")
        .fetch_one(&db)
        .await
        .unwrap();
    assert!(days);
    // A fresh session is not rewritten on every request.
    let before: time::OffsetDateTime =
        sqlx::query_scalar("select last_seen_at from sessions").fetch_one(&db).await.unwrap();
    me(&app, &cookie).await;
    let after: time::OffsetDateTime =
        sqlx::query_scalar("select last_seen_at from sessions").fetch_one(&db).await.unwrap();
    assert_eq!(before, after);
}

#[sqlx::test(migrations = "./migrations")]
async fn signup_can_be_disabled(db: PgPool) {
    let (app, _dir) = test_app_with(db, |c| c.allow_signup = false);
    let (status, _, body) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(json_of(&body)["error"]["code"], "forbidden");
}

#[sqlx::test(migrations = "./migrations")]
async fn signup_validates_its_input(db: PgPool) {
    let (app, _dir) = test_app(db);
    let long_name = "n".repeat(101);
    let long_password = "p".repeat(257);
    let cases = [
        json!({ "email": "nope", "name": "Ann", "password": "correct horse" }),
        json!({ "email": "a@nodot", "name": "Ann", "password": "correct horse" }),
        json!({ "email": "a@x.", "name": "Ann", "password": "correct horse" }),
        json!({ "email": "@x.io", "name": "Ann", "password": "correct horse" }),
        json!({ "email": "a@x.io", "name": "   ", "password": "correct horse" }),
        json!({ "email": "a@x.io", "name": long_name, "password": "correct horse" }),
        json!({ "email": "a@x.io", "name": "Ann", "password": "short" }),
        json!({ "email": "a@x.io", "name": "Ann", "password": long_password }),
        json!({ "email": "a@x.io" }),
    ];
    for body in cases {
        let (status, _, response) = send(&app, post("/api/auth/signup", body.clone(), None)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(json_of(&response)["error"]["message"].as_str().is_some_and(|m| !m.is_empty()));
    }
    // Surrounding whitespace is trimmed.
    let body = json!({ "email": "  a@x.io ", "name": " Ann ", "password": "correct horse" });
    let (status, _, response) = send(&app, post("/api/auth/signup", body, None)).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(json_of(&response)["user"]["name"], "Ann");
    assert_eq!(json_of(&response)["user"]["email"], "a@x.io");
}

#[sqlx::test(migrations = "./migrations")]
async fn cross_origin_posts_are_rejected(db: PgPool) {
    let (app, _dir) = test_app(db);
    let (_, headers, _) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    let cookie = session_cookie(&headers);
    let request = |origin: &str| {
        Request::post("/api/auth/logout")
            .header(header::HOST, "schematic.example")
            .header(header::ORIGIN, origin)
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap()
    };
    let (status, _, body) = send(&app, request("https://evil.example")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(json_of(&body)["error"]["code"], "forbidden");
    assert_eq!(me(&app, &cookie).await.0, StatusCode::OK, "the session survived");
    assert_eq!(send(&app, request("null")).await.0, StatusCode::FORBIDDEN);
    assert_eq!(send(&app, request("https://schematic.example")).await.0, StatusCode::NO_CONTENT);

    // Behind a proxy that rewrites `Host`, the client-facing host comes in `X-Forwarded-Host`.
    let proxied = |forwarded: &str| {
        Request::post("/api/auth/logout")
            .header(header::HOST, "127.0.0.1:8080")
            .header(header::ORIGIN, "http://localhost:5173")
            .header("x-forwarded-host", forwarded)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(send(&app, proxied("localhost:5173")).await.0, StatusCode::NO_CONTENT);
    assert_eq!(send(&app, proxied("localhost:5173, internal:80")).await.0, StatusCode::NO_CONTENT);
    assert_eq!(send(&app, proxied("evil.example")).await.0, StatusCode::FORBIDDEN);
}

#[sqlx::test(migrations = "./migrations")]
async fn password_hash_is_never_exposed(db: PgPool) {
    let (app, _dir) = test_app(db.clone());
    let (_, h1, b1) = send(&app, post("/api/auth/signup", signup_body("a@x.io"), None)).await;
    let login = json!({ "email": "a@x.io", "password": "correct horse" });
    let (_, _, b2) = send(&app, post("/api/auth/login", login, None)).await;
    let (_, _, b3) = {
        let req = Request::get("/api/auth/me").header(header::COOKIE, session_cookie(&h1)).body(Body::empty()).unwrap();
        send(&app, req).await
    };
    let stored: String = sqlx::query_scalar("select password_hash from users").fetch_one(&db).await.unwrap();
    assert!(stored.starts_with("$argon2id$"));
    for body in [b1, b2, b3] {
        assert!(!body.contains("password") && !body.contains("argon2"), "{body}");
    }
}
