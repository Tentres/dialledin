-- The table the watcher drains. ALREADY APPLIED to the project
-- (srbhqgiiwzgaqpdhsita) on 19 Dec 2026 as migration `add_cv_requests_queue`.
--
-- This is a record of what the watcher depends on, NOT a migration set: the rest
-- of the schema (applications, settings, sponsors) exists only in the remote
-- database and is not captured anywhere in this repo. Do not expect running this
-- file to give you a working database.
--
-- Footgun, same as the other tables: the policy hardcodes the owner's user id.
-- If that account is ever deleted and recreated, the id changes and this policy
-- must be updated or the queue silently returns nothing.

create table public.cv_requests (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,

  status         text not null default 'queued'
                   check (status in ('queued','running','done','error')),

  -- Which agent handles this. Only 'claude-code' is implemented; the column
  -- exists so a second target later is a row value, not a migration.
  target         text not null default 'claude-code',

  application_id bigint references public.applications(id) on delete set null,
  role           text,
  company        text,
  link           text,

  -- UNTRUSTED advert text. Fed to an agent, so the watcher wraps it in
  -- nonce-delimited markers and tells the agent to treat it as data.
  description    text not null,

  output_path    text,
  error          text,
  attempts       integer not null default 0
);

create index cv_requests_pending_idx
  on public.cv_requests (created_at)
  where status = 'queued';

alter table public.cv_requests enable row level security;

create policy owner_all_cv_requests on public.cv_requests
  for all
  using (auth.uid() = '3d455937-8109-48bd-a2d6-92622a1412c7'::uuid)
  with check (auth.uid() = '3d455937-8109-48bd-a2d6-92622a1412c7'::uuid);
