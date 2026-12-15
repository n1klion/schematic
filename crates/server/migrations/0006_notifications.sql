-- In-app notifications, one row per recipient. Rows are created by events::emit (see src/events.rs).
-- `comment_id` has no foreign key: comments are only soft-deleted and the id is a pure reference for the client.
create table notifications (
    id              uuid primary key,
    user_id         uuid not null references users (id) on delete cascade,
    kind            text not null check (kind in ('thread_created', 'reply', 'thread_resolved', 'revision_published')),
    project_id      uuid not null references projects (id) on delete cascade,
    thread_id       uuid references comment_threads (id) on delete cascade,
    comment_id      uuid,
    revision_number int,
    actor_id        uuid references users (id) on delete set null,
    excerpt         text not null default '',
    created_at      timestamptz not null default now(),
    read_at         timestamptz
);
create index notifications_user_read_created_idx on notifications (user_id, read_at, created_at desc);
