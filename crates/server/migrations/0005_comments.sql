-- Comment threads are anchored to a table (column_name null) or a column of a table in one schema file.
-- The anchor ids follow renames (see routes/files.rs). Threads stay when their file is deleted (file_id becomes
-- null, file_path is kept) or when the anchor no longer exists in the text; the API reports that on read.
create table comment_threads (
    id          uuid primary key,
    project_id  uuid not null references projects (id) on delete cascade,
    file_id     uuid references files (id) on delete set null,
    file_path   text not null,
    table_id    text not null,
    column_name text,
    created_by  uuid references users (id) on delete set null,
    created_at  timestamptz not null default now(),
    resolved_at timestamptz,
    resolved_by uuid references users (id) on delete set null
);
create index comment_threads_project_id_idx on comment_threads (project_id);
create index comment_threads_file_id_idx on comment_threads (file_id);

-- Deleting a comment only sets deleted_at, so replies keep their context.
create table comments (
    id         uuid primary key,
    thread_id  uuid not null references comment_threads (id) on delete cascade,
    author_id  uuid references users (id) on delete set null,
    body       text not null,
    created_at timestamptz not null default now(),
    edited_at  timestamptz,
    deleted_at timestamptz
);
create index comments_thread_id_created_at_idx on comments (thread_id, created_at);
