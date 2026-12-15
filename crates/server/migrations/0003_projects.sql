-- Projects hold schema files; roles are ordered viewer < commenter < editor < owner.
create type project_role as enum ('viewer', 'commenter', 'editor', 'owner');

create table projects (
    id          uuid primary key,
    name        text not null,
    description text not null default '',
    created_by  uuid references users (id) on delete set null,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now(),
    deleted_at  timestamptz
);

create table project_members (
    project_id uuid not null references projects (id) on delete cascade,
    user_id    uuid not null references users (id) on delete cascade,
    role       project_role not null,
    created_at timestamptz not null default now(),
    primary key (project_id, user_id)
);
create index project_members_user_id_idx on project_members (user_id);

-- The file row holds the draft: schema text and layout JSON ('' = none). `version` drives optimistic concurrency.
create table files (
    id         uuid primary key,
    project_id uuid not null references projects (id) on delete cascade,
    path       text not null,
    text       text not null default '',
    layout     text not null default '',
    version    bigint not null default 1,
    updated_at timestamptz not null default now(),
    updated_by uuid references users (id) on delete set null,
    created_at timestamptz not null default now(),
    unique (project_id, path)
);

-- Only the SHA-256 of the link token is stored.
create table share_links (
    id         uuid primary key,
    project_id uuid not null references projects (id) on delete cascade,
    token_hash bytea not null unique,
    role       project_role not null check (role <> 'owner'),
    created_by uuid references users (id) on delete set null,
    created_at timestamptz not null default now(),
    expires_at timestamptz,
    revoked_at timestamptz
);
create index share_links_project_id_idx on share_links (project_id);
