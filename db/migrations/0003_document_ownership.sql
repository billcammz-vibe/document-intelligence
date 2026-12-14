-- Adds document ownership, scoped to Supabase Auth users. Only `documents`
-- needs the column -- document_files/pages/chunks all reach it via their
-- existing FK to documents.id, so ownership checks (added in a later
-- stage, not here) join through the parent instead of duplicating the
-- column on every child table.
--
-- Nullable, no default, no backfill: every existing row keeps
-- owner_id = null on purpose. That is the quarantine state decided before
-- this stage began -- a legacy document is neither deleted nor
-- auto-assigned to anyone; it simply has no owner yet. No API route reads
-- or enforces this column in this migration; that wiring is a later stage.
--
-- `on delete set null` rather than `on delete cascade`: if a Supabase Auth
-- user is ever deleted, their documents become quarantined again (and so
-- recoverable) instead of being destroyed along with the account.
--
-- No RLS is added here (deferred, per the approved architecture) -- the
-- restricted app_runtime role from Stage 1 plus application-level checks
-- (added in a later stage) are the enforcement layer for now.

alter table documents
  add column owner_id uuid references auth.users (id) on delete set null;

create index documents_owner_id_idx on documents (owner_id);
