-- Users are independent of how they sign in: `password_hash` is null for accounts that will use OAuth or magic links.
create table users (
    id            uuid primary key,
    email         citext not null unique,
    name          text not null,
    password_hash text,
    created_at    timestamptz not null default now()
);

-- Cookie sessions. Only the SHA-256 of the token is stored, so a leaked database does not leak live sessions.
create table sessions (
    token_hash   bytea primary key,
    user_id      uuid not null references users (id) on delete cascade,
    created_at   timestamptz not null default now(),
    expires_at   timestamptz not null,
    last_seen_at timestamptz not null
);
create index sessions_user_id_idx on sessions (user_id);
create index sessions_expires_at_idx on sessions (expires_at);
