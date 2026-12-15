-- Published revisions are immutable snapshots of the draft files. Contents are stored once per distinct value
-- (keyed by SHA-256), so publishing a large schema again only adds the files that actually changed.
create table blobs (
    hash    bytea primary key,
    content text not null
);

create table revisions (
    id         uuid primary key,
    project_id uuid not null references projects (id) on delete cascade,
    number     int not null,
    message    text not null,
    created_by uuid references users (id) on delete set null,
    created_at timestamptz not null default now(),
    unique (project_id, number)
);

create table revision_files (
    revision_id uuid not null references revisions (id) on delete cascade,
    path        text not null,
    text_hash   bytea not null references blobs (hash),
    layout_hash bytea not null references blobs (hash),
    primary key (revision_id, path)
);
create index revision_files_text_hash_idx on revision_files (text_hash);
create index revision_files_layout_hash_idx on revision_files (layout_hash);
