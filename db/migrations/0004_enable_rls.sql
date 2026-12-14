-- Enable Row-Level Security on every table reachable from the application's
-- restricted app_runtime role, as a second, database-enforced layer behind
-- the owner_id checks already built into every route/query (see
-- src/lib/retrieval/search.ts, src/lib/ingestion/ingest.ts, and the
-- documents/[id]/* routes) -- not a replacement for them.
--
-- This app does not go through PostgREST, so Supabase's usual auth.uid()
-- policy pattern cannot work here: auth.uid() reads request.jwt.claims,
-- which only PostgREST sets for an end user's own JWT. This app connects as
-- one shared app_runtime role for every user via a pooled pg.Pool, so
-- auth.uid() would evaluate to null on every one of these connections.
--
-- Instead, every policy below reads a custom, application-set session
-- variable, app.current_user_id, established per-request by
-- queryAsUser()/withTransactionAsUser() (src/lib/db.ts, Stage 2.5.1/2.5.2)
-- via `set_config('app.current_user_id', $1, true)` -- transaction-local
-- ("set local" semantics), so it can never leak across a reused pooled
-- connection into an unrelated request.
--
-- current_app_user_id() centralizes a real, verified Postgres quirk (see
-- src/lib/db.ts's queryAsUser doc comment and tests/dbQueryAsUser.test.ts):
-- a never-touched connection reports this setting as a true NULL, but once
-- *any* transaction on that connection has set it, it reverts to an empty
-- string '' (not NULL) after commit/rollback, for that connection's whole
-- remaining life. A bare `current_setting(...)::uuid` cast would throw
-- `invalid input syntax for type uuid: ""` on most later queries that
-- happen to land on a touched connection, rather than failing closed. This
-- function's nullif(...) treats both states identically, so every policy
-- below fails closed (no match) in both instead of erroring in one of them.
create function current_app_user_id() returns uuid
language sql
stable
as $$
  select nullif(current_setting('app.current_user_id', true), '')::uuid
$$;

-- EXECUTE is revoked from PUBLIC for the same reason match_chunks() had it
-- revoked in 0002_harden_match_chunks.sql: CREATE FUNCTION grants EXECUTE to
-- PUBLIC by default. app_runtime's own grant is issued explicitly by
-- scripts/provision-app-runtime.mjs (which must be re-run after this
-- migration, the same way it had to be re-run after match_chunks() was
-- dropped and recreated in the Stage 1 final correction -- dropping or
-- recreating a function clears grants on it; this migration only creates
-- it fresh, but the explicit PUBLIC revoke/app_runtime grant split is kept
-- consistent with that established convention regardless).
revoke execute on function current_app_user_id() from public;

-- documents: owner_id lives directly on the table.
alter table documents enable row level security;

create policy documents_owner_access on documents
  for all
  using (owner_id = current_app_user_id())
  with check (owner_id = current_app_user_id());

-- document_files, pages, chunks: no owner_id column of their own --
-- ownership is established via the parent documents row. RLS does not
-- cascade through foreign keys, so each needs its own policy; all three
-- use the identical "does a documents row I own reference this child row"
-- shape, differing only in which column joins back to documents.id.
alter table document_files enable row level security;

create policy document_files_owner_access on document_files
  for all
  using (
    exists (
      select 1 from documents d
      where d.id = document_files.document_id
        and d.owner_id = current_app_user_id()
    )
  )
  with check (
    exists (
      select 1 from documents d
      where d.id = document_files.document_id
        and d.owner_id = current_app_user_id()
    )
  );

alter table pages enable row level security;

create policy pages_owner_access on pages
  for all
  using (
    exists (
      select 1 from documents d
      where d.id = pages.document_id
        and d.owner_id = current_app_user_id()
    )
  )
  with check (
    exists (
      select 1 from documents d
      where d.id = pages.document_id
        and d.owner_id = current_app_user_id()
    )
  );

alter table chunks enable row level security;

create policy chunks_owner_access on chunks
  for all
  using (
    exists (
      select 1 from documents d
      where d.id = chunks.document_id
        and d.owner_id = current_app_user_id()
    )
  )
  with check (
    exists (
      select 1 from documents d
      where d.id = chunks.document_id
        and d.owner_id = current_app_user_id()
    )
  );

-- match_chunks() is `security invoker` (0002_harden_match_chunks.sql), so
-- its internal query against chunks/documents automatically respects these
-- policies for whatever role and app.current_user_id value called it --
-- no change to the function itself is needed.
--
-- app_runtime was provisioned nosuperuser/nobypassrls (Stage 1) and is not
-- the owner of any of these tables (the migration-admin role is), so RLS
-- applies to it in full; the admin role (DATABASE_URL, used by
-- scripts/migrate.mjs and provision-app-runtime.mjs) bypasses RLS as the
-- table owner, same as always.
--
-- A quarantined document (owner_id is null) is invisible under every
-- app.current_user_id value, including the "unset" (null) state itself --
-- `null = null` is null/false in SQL, never true -- consistent with the
-- app-level behavior already in place since Stage 2.2/2.3, not a change.
