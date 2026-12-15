-- Personal API tokens for agents and scripts. Only the SHA-256 of the token is stored; `prefix` (the first 8
-- characters after `sch_`) is kept for display. `scopes` always holds `read` and optionally `comment` and `write`.
-- `project_ids` null means every project the user can access. Revoking only sets `revoked_at`: the row stays so
-- that revisions, comments and notifications keep showing which agent made them.
create table api_tokens (
    id           uuid primary key,
    user_id      uuid not null references users (id) on delete cascade,
    name         text not null,
    token_hash   bytea not null unique,
    prefix       text not null,
    scopes       text[] not null,
    project_ids  uuid[],
    created_at   timestamptz not null default now(),
    last_used_at timestamptz,
    expires_at   timestamptz,
    revoked_at   timestamptz
);
create index api_tokens_user_id_idx on api_tokens (user_id);

-- Which token (if any) was behind the user that did it.
alter table revisions     add column created_by_token_id uuid references api_tokens (id) on delete set null;
alter table comments      add column author_token_id     uuid references api_tokens (id) on delete set null;
alter table files         add column updated_by_token_id uuid references api_tokens (id) on delete set null;
alter table notifications add column actor_token_id      uuid references api_tokens (id) on delete set null;
