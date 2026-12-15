# REST API

JSON over HTTP under `/api`. The machine-readable OpenAPI 3.1 description is served at `GET /api/openapi.json` (source:
`crates/server/openapi.json`) and a browsable page at `GET /api/docs`; this file is the guide.

- **Auth**: for agents and scripts a personal **API token**: `Authorization: Bearer sch_...` (see
  [API tokens](#api-tokens)). The web app uses a cookie session (`schematic_session`, `HttpOnly`), set by `signup` and
  `login`. Mutating cookie requests with an `Origin` header must match the `Host`; requests with a bearer token skip
  that check (a browser never adds `Authorization` on its own).
- **Share links**: send `X-Share-Token: <token>` on any project call to get the link's role. Anonymous callers get at
  most `viewer`, whatever the link's role. A signed-in caller gets the higher of their membership and the link role.
- **Roles**: `viewer < commenter < editor < owner`.
- **Agents**: every response that shows an author also has `agent: {token_id, name} | null`, set when the change was
  made with an API token (the author is then the token's user). It keeps the name after the token is revoked.
- **Timestamps**: RFC 3339. **IDs**: UUIDs; a malformed id in a path is a 404.
- **Errors**: status code plus a body

```json
{ "error": { "code": "conflict", "message": "a file with this path exists" } }
```

| Status | `code`         | Meaning                                                              |
| ------ | -------------- | -------------------------------------------------------------------- |
| 400    | `bad_request`  | invalid body or value                                                |
| 401    | `unauthorized` | sign in required, wrong email/password, or an invalid, expired or revoked token |
| 403    | `forbidden`    | you can see the project but your role is too low                     |
| 404    | `not_found`    | missing, deleted, or no access (existence is never revealed)         |
| 409    | `conflict`     | duplicate path/member, last owner, or stale `base_version`           |
| 503    | `unavailable`  | database down                                                        |

A stale `base_version` adds `"current_version": N` to the error object.

## Auth

| Method and path          | Body                          | Result                                  |
| ------------------------ | ----------------------------- | --------------------------------------- |
| `POST /api/auth/signup`  | `{email, name, password}`     | 201 `{user}` + cookie (400 invalid, 403 if disabled, 409 email taken) |
| `POST /api/auth/login`   | `{email, password}`           | 200 `{user}` + cookie (401 wrong email or password) |
| `POST /api/auth/logout`  |                               | 204, clears the cookie                  |
| `GET /api/auth/me`       |                               | 200 `{user, token}` or 401; `token` is `{id, name, scopes, project_ids}` for a bearer token, else `null` |

`user` is `{id, email, name, created_at}`. Also `GET /api/health` (`{status, db}`, 503 when the database is down),
`GET /api/version` (`{server, core}`), `GET /api/openapi.json` and `GET /api/docs`.

## API tokens

A token is a personal credential for an agent or script. Create it in the web app (user menu, "API tokens") or with
`POST /api/tokens`, and send it on every request:

```sh
curl -H "Authorization: Bearer sch_..." https://schematic.example/api/projects
```

| Method and path             | Body / result                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/tokens`           | `[{id, name, prefix, scopes, projects, created_at, last_used_at, expires_at, revoked}]` (never the secret; includes revoked ones) |
| `POST /api/tokens`          | `{name, scopes?, project_ids?, expires_in_days?}` -> 201 the same object plus `token` |
| `DELETE /api/tokens/{id}`   | revokes (idempotent), 204; the token stops working at once, the row stays              |

These three need a cookie session: with a token they are a 403, so a token cannot create or revoke tokens.

- **Format**: `sch_` plus 43 base64url characters (32 random bytes). Only the SHA-256 is stored, the secret is
  returned once by `POST` and cannot be shown again. `prefix` is its first 8 characters after `sch_`, to recognise it.
- **Body**: `name` 1 to 100 characters (for example `Claude Code`); `scopes` a subset of `read`, `comment`, `write`
  (`read` is always included); `project_ids` 1 to 100 projects you are a member of, omit for all your projects;
  `expires_in_days` 1 to 3650, omit for no expiry. At most 50 active (not revoked, not expired) tokens per user (409).
  `projects` in the answer is `[{id, name}]` or `null` for all.
- **Scopes**: a token acts as you, but never above what its scopes allow. The effective role in a project is the
  lower of your own role there and the scope cap: `read` gives `viewer`, `comment` gives `commenter`, `write` gives
  `editor` and also includes `comment`. A token is never an `owner`, whatever you are.
- **Project limit**: with `project_ids` the token sees only those projects: any other project is a 404 and
  `GET /api/projects` and the notification list only contain the allowed ones.
- **What tokens cannot do** (403): create or revoke tokens, create projects, delete projects (owner), manage members
  and share links, accept a share link (`/join`), mark notifications read, and open `/api/ws`.
- **Invalid tokens** are a 401, never anonymous access: unknown, malformed, expired and revoked tokens, even when a
  valid cookie or `X-Share-Token` is sent alongside. With a valid bearer token a cookie is ignored, and so is
  `X-Share-Token`: the token's own access decides.
- `last_used_at` is updated at most once a minute.

## Projects

| Method and path               | Role     | Body / result                                                            |
| ----------------------------- | -------- | ------------------------------------------------------------------------ |
| `GET /api/projects`           | signed in | projects you are a member of, newest `updated_at` first (a token: only its projects, `role` capped by its scopes) |
| `POST /api/projects`          | session  | `{name, description?}` -> 201 project (without counts); you become owner; creates `schema.schm`  |
| `GET /api/projects/{id}`      | viewer   | project with your effective `role` (works with a share token)            |
| `PATCH /api/projects/{id}`    | editor   | `{name?, description?}` -> project                                       |
| `DELETE /api/projects/{id}`   | owner    | soft delete, 204                                                         |

```json
// GET /api/projects
[{ "id": "019...", "name": "Shop", "description": "", "role": "owner", "member_count": 1, "file_count": 1,
   "created_at": "2026-01-01T10:00:00Z", "updated_at": "2026-01-01T10:00:00Z" }]

// GET /api/projects/{id}
{ "id": "019...", "name": "Shop", "description": "", "role": "viewer",
  "created_at": "...", "updated_at": "...",
  "latest_revision": 3, "has_unpublished_changes": true }
```

`latest_revision` is the newest revision number or `null`. `has_unpublished_changes` is true when the draft differs
from the latest revision (paths, texts or layouts), or, with no revision yet, when some file has non-empty text.

## Files

A file holds the draft: schema `text` and the `layout` JSON (`""` = none). `path` is 1 to 200 characters, ends with
`.schm`, has no leading/trailing/double slash, no `..`, no backslash, no control characters, and is unique per
project. Text is limited to 16 MiB.

| Method and path                           | Role   | Body / result                                              |
| ----------------------------------------- | ------ | ---------------------------------------------------------- |
| `GET /api/projects/{id}/files`            | viewer | `[{id, path, version, updated_at, updated_by, agent}]` (no text)  |
| `POST /api/projects/{id}/files`           | editor | `{path, text?}` -> 201 `{id, path, version, updated_at, diagnostics}` |
| `GET /api/projects/{id}/files/{file_id}`  | viewer | full file with `diagnostics`                               |
| `PUT /api/projects/{id}/files/{file_id}`  | editor | `{text?, layout?, base_version}` -> `{version, updated_at, diagnostics}` |
| `PATCH /api/projects/{id}/files/{file_id}`| editor | `{path}` -> `{id, path, updated_at}`                       |
| `DELETE /api/projects/{id}/files/{file_id}` | editor | 204 (the last file may be deleted)                       |

`PUT` is optimistic: `base_version` must equal the file's current `version`, otherwise 409 with `current_version`.
Omitted fields are kept; each save increments `version`. `layout` must be `""` or a JSON object the core layout
format accepts. `diagnostics` is the parser output for the saved text, so agents get feedback on every write; it is `null` when only `layout` was sent.

```json
// GET /api/projects/{id}/files/{file_id}
{ "id": "019...", "path": "schema.schm", "text": "postgres main { ... }", "layout": "", "version": 3,
  "updated_at": "2026-01-01T10:00:00Z", "updated_by": "Ann",
  "diagnostics": [{ "severity": "error", "code": "duplicate", "message": "table `users` is defined twice", "span": {"start": 0, "end": 1},
                    "line": 1, "col": 1 }] }

// PUT body, and the conflict answer
{ "text": "postgres main { ... }", "base_version": 3 }
{ "error": { "code": "conflict", "message": "the file was changed by someone else: current version is 4",
             "current_version": 4 } }
```

## Revisions

The files hold the draft. Publishing snapshots all draft files into a numbered, immutable revision (1, 2, ...).
Contents are stored once per SHA-256, so unchanged files cost nothing on the next publish.

| Method and path                                          | Role   | Body / result                                         |
| -------------------------------------------------------- | ------ | ----------------------------------------------------- |
| `POST /api/projects/{id}/revisions`                      | editor | `{message}` (trimmed, 1 to 500 chars) -> 201 revision |
| `GET /api/projects/{id}/revisions?before=&limit=`        | viewer | newest first; `limit` 1..=200 (default 50); `before` is a revision number (exclusive) |
| `GET /api/projects/{id}/revisions/{number}`              | viewer | revision with `files: [{path, size}]` (size in bytes) |
| `GET /api/projects/{id}/revisions/{number}/file?path=`   | viewer | `{path, text, layout, diagnostics}`; 404 for an unknown path |
| `GET /api/projects/{id}/revisions/{number}/diff?against=`| viewer | per-path changes, see below                           |
| `POST /api/projects/{id}/revisions/{number}/restore`     | editor | replaces the draft files, creates no revision -> `[file]` |

A revision is `{number, message, created_by: {id, name} | null, agent, created_at, summary: {added, removed, changed}}`;
`summary` counts paths against the previous revision (all paths are added in revision 1). Publishing is serialized
per project; when the draft equals the latest revision it is a 409 `nothing to publish`.

`diff` lists what takes the `against` side to this revision: `against` is a revision number, `draft` or `previous`
(the default; empty for revision 1). With `draft` it is therefore what restoring this revision would change.
Unchanged paths are omitted.

```json
{ "files": [{ "path": "schema.schm", "status": "changed", "layout_changed": false,
    "changes": [{ "display": "→ column d.users.mail → d.users.email", "kind": "renamed", "object": "column",
                  "id": "d.users.email", "renamed_from": "d.users.mail" }] }] }
```

`status` is `added`, `removed` or `changed`. Each change is the core `Change` JSON plus a `display` line.

`restore` updates the files whose text or layout differ (their `version` increases), creates the missing paths,
deletes paths that are not in the revision, and returns the new file list (same shape as `GET .../files`).

## Comments

Threads of comments are anchored to a table (`column: null`) or to a column of a table in one file. `table` is a table
id (`db.users`, `db.schema.users`); when creating, an unambiguous table name (`users`) is accepted and normalized to
the id. Both must exist in the file's current draft, else 400. A body is trimmed and has 1 to 10000 characters.

| Method and path                                                 | Role                             | Body / result |
| --------------------------------------------------------------- | -------------------------------- | ------------- |
| `GET /api/projects/{id}/comments?file_id=&status=&anchor_status=` | viewer                         | threads, newest activity first; `status` is `open` (default), `resolved` or `all` |
| `POST /api/projects/{id}/comments`                              | commenter                        | `{file_id, table, column?, body}` -> 201 thread |
| `GET /api/projects/{id}/comments/counts?file_id=`               | viewer                           | `[{file_id, table, column, open}]`: open threads per anchor, for canvas markers (no parsing) |
| `POST /api/projects/{id}/comments/{thread_id}/replies`          | commenter                        | `{body}` -> 201 comment; also on resolved threads, which stay resolved |
| `PATCH /api/projects/{id}/comments/{thread_id}/{comment_id}`    | commenter, the comment's author  | `{body}` -> comment with `edited_at` |
| `DELETE /api/projects/{id}/comments/{thread_id}/{comment_id}`   | commenter, the author; or editor | 204 |
| `POST /api/projects/{id}/comments/{thread_id}/resolve`          | the thread's creator; or editor  | -> thread (a resolved thread stays as it is) |
| `POST /api/projects/{id}/comments/{thread_id}/reopen`           | the thread's creator; or editor  | -> thread |

Share links give anonymous callers at most the viewer role, so they can read comments but not write any.

```json
{ "id": "...", "file_id": "...", "file_path": "schema.schm",
  "anchor": { "table": "d.users", "column": "email" }, "anchor_status": "ok",
  "created_by": { "id": "...", "name": "ann" }, "created_at": "...",
  "resolved_at": null, "resolved_by": null, "last_activity_at": "...",
  "comments": [{ "id": "...", "author": { "id": "...", "name": "ann" }, "body": "Unique?",
                 "created_at": "...", "edited_at": null, "deleted": false }] }
```

`created_by`, `resolved_by` and `author` are `null` once the user is deleted. Deleting a comment is a soft delete: it
stays in `comments` with `deleted: true` and `body: null`. When no live comment is left in a thread (for example the
only comment of a thread was deleted) the thread is deleted with it.

Anchors follow renames: saving a file text (`PUT .../files/{file_id}`) moves the threads of a renamed table and of a
renamed column (also in a renamed table) to the new ids, in the same transaction as the save. Renaming a file updates
`file_path`. Threads are never deleted by changes to the schema; `anchor_status` is computed on every read from the
file's current draft: `ok`, `missing_column`, `missing_table`, or `missing_file` (file deleted, `file_id` is `null`
and `file_path` keeps the last path). Restoring a revision replaces draft texts without following renames.

## Members

| Method and path                               | Role                  | Body / result                          |
| --------------------------------------------- | --------------------- | -------------------------------------- |
| `GET /api/projects/{id}/members`              | viewer                | `[{user: {id, name, email}, role}]`    |
| `POST /api/projects/{id}/members`             | owner                 | `{email, role}` -> 201 member; 404 unknown email, 409 already a member |
| `PATCH /api/projects/{id}/members/{user_id}`  | owner                 | `{role}` -> member                     |
| `DELETE /api/projects/{id}/members/{user_id}` | owner, or yourself    | 204                                    |

A project always keeps at least one owner: removing or downgrading the last one is a 409.

## Share links

| Method and path                                | Role   | Body / result                                              |
| ---------------------------------------------- | ------ | ---------------------------------------------------------- |
| `GET /api/projects/{id}/share-links`           | editor | `[{id, role, created_by, created_at, expires_at, revoked}]` (never the token) |
| `POST /api/projects/{id}/share-links`          | editor | `{role, expires_in_days?}` -> 201 `{id, role, token, url_path}`; `role` is not `owner` |
| `DELETE /api/projects/{id}/share-links/{link_id}` | editor | revoke, 204                                             |
| `GET /api/share/{token}`                       | none   | `{project: {id, name}, role}`; 404 if revoked/expired/unknown |
| `POST /api/share/{token}/join`                 | signed in | adds you as a member with the link's role, or upgrades you (never downgrades) -> `{project_id, role}` |

Members and share links are managed with a session: API tokens get 403 on the write endpoints (and on the share-link
list), they may only list members.

The token is shown once, in the `POST` answer; `url_path` is `/s/<token>`, the page the web app opens. The web app then
sends the token in `X-Share-Token` on every API call.

## Notifications

In-app only (no email). A notification is created per recipient, never for the actor, only for current members of the
project, one per person per event:

| `kind`               | When                                  | Recipients                                              |
| -------------------- | ------------------------------------- | ------------------------------------------------------- |
| `thread_created`     | a thread is created                   | owners and editors                                      |
| `reply`              | a reply is posted                     | the thread's participants (its creator and everyone who commented in it) |
| `thread_resolved`    | a thread is resolved (not on reopen)  | the thread's participants                               |
| `revision_published` | a revision is published               | all members                                             |

Notifications of projects you are no longer a member of (or deleted ones) are hidden and not counted.

| Method and path                                          | Result |
| -------------------------------------------------------- | ------ |
| `GET /api/notifications?unread_only=&before=&limit=`     | items, newest first. `limit` 1 to 100 (default 30); `before` is the id of the last item of the previous page (or an RFC 3339 time), exclusive |
| `GET /api/notifications/unread_count`                    | `{count}` |
| `POST /api/notifications/read`                           | `{ids: [...]}` (at most 500) or `{all: true}`, optionally with `{project_id}` to limit it to one project -> 204 |

The list and the counter work with a token (limited to its projects); marking as read needs a session. An item:

```json
{ "id": "...", "kind": "reply", "project": { "id": "...", "name": "Shop" },
  "thread_id": "...", "comment_id": "...", "revision_number": null,
  "anchor": { "table": "shop.orders", "column": "status" },
  "actor": { "id": "...", "name": "bob" }, "agent": null, "excerpt": "First 140 characters of the comment...",
  "created_at": "...", "read_at": null }
```

`thread_id`, `comment_id` and `anchor` are `null` for `revision_published`, `revision_number` is `null` for the comment
kinds. `anchor` is not stored: it is the thread's current anchor (it follows renames; `column` is `null` for a table).
`excerpt` is the comment text (for `thread_resolved`: the thread's first comment) or the revision message, on one line,
shortened to 140 characters. `actor` is `null` once the user is deleted. `agent` is set when the actor used an API token.

### WebSocket

`GET /api/ws` upgrades to a WebSocket that pushes changes to a signed-in browser tab. Anonymous share-link visitors
and API tokens (403) cannot connect (they poll the REST API).

- **Security**: the handshake needs the session cookie (401 without) and an `Origin` header that matches the `Host`
  or the first `X-Forwarded-Host`; a foreign or missing `Origin` is a 403. The server ignores everything the client
  sends, pings every 30 s, and closes the socket when the session has ended.
- **Messages** (JSON text frames, server to client):

```json
{ "type": "unread", "count": 3 }
{ "type": "notification", "notification": { "...": "same shape as an item of GET /api/notifications" } }
{ "type": "project_changed", "project_id": "...", "what": "comments" }
```

`unread` is sent right after connecting and whenever the count changes (new notification, or `POST .../read` from any
tab). `project_changed` goes to every connected member of the project, the actor's other tabs included, and carries no
content: the client refetches what it shows. `what` is `comments` (a comment or thread was created, edited, deleted,
resolved or reopened), `revision` (published or restored) or `files` (a file was created, renamed or deleted, its text
was saved, or a revision was restored). Layout-only saves are not announced.

- **Delivery**: best effort. Nothing is queued while a client is offline: after (re)connecting the client should
  reload what it shows. A client that does not keep up is disconnected and reconnects.
- **Single instance**: the connection registry is in the memory of one server process (`crates/server/src/hub.rs`).
  Running several instances would need a shared bus between them (for example Postgres `LISTEN` / `NOTIFY`); that is
  not implemented.
