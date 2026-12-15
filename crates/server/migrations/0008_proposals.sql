-- Proposals: an agent (or anyone who may comment) proposes a change set against a published revision; an editor
-- reviews the diff, may edit it, and then applies (to the draft, or publishing a revision) or rejects it.
-- `proposal_files` holds only the paths the proposal changes relative to its base revision; the contents are
-- shared blobs (see 0004). A path with `deleted` is removed, the other paths are added or replaced.
create table proposals (
    id                  uuid primary key,
    project_id          uuid not null references projects (id) on delete cascade,
    number              int not null,
    title               text not null,
    description         text not null default '',
    status              text not null check (status in ('open', 'applied', 'rejected', 'withdrawn')),
    -- The revision number the proposal is based on; null: based on the empty project.
    base_revision       int,
    created_by          uuid references users (id) on delete set null,
    created_by_token_id uuid references api_tokens (id) on delete set null,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    closed_at           timestamptz,
    closed_by           uuid references users (id) on delete set null,
    closed_by_token_id  uuid references api_tokens (id) on delete set null,
    close_reason        text,
    applied_revision    int,
    unique (project_id, number),
    foreign key (project_id, base_revision) references revisions (project_id, number)
);
create index proposals_project_status_idx on proposals (project_id, status);

create table proposal_files (
    proposal_id uuid not null references proposals (id) on delete cascade,
    path        text not null,
    text_hash   bytea references blobs (hash),
    layout_hash bytea references blobs (hash),
    deleted     boolean not null default false,
    primary key (proposal_id, path),
    check (deleted or (text_hash is not null and layout_hash is not null))
);
create index proposal_files_text_hash_idx on proposal_files (text_hash);
create index proposal_files_layout_hash_idx on proposal_files (layout_hash);

-- The revision a proposal was applied as.
alter table revisions add column proposal_id uuid references proposals (id) on delete set null;

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'thread_created', 'reply', 'thread_resolved', 'revision_published',
    'proposal_created', 'proposal_applied', 'proposal_rejected'));
alter table notifications add column proposal_number int;
