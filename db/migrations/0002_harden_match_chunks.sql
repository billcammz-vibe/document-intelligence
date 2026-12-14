-- Harden match_chunks() in two ways:
--
-- 1. The third argument previously defaulted to null, so a call site that
--    *omitted* it entirely got "search every ready document" with no
--    compile/runtime error at all. Removing the default makes a missing
--    argument a loud call-site error (wrong arity -- no matching function
--    signature).
--
-- 2. An explicit `null` used to be accepted too, and silently searched every
--    ready document the same way. That is now a hard error: the function
--    body (necessarily procedural now, hence `language plpgsql` instead of
--    `language sql`) raises an exception if filter_document_ids is null.
--    A caller that genuinely wants an unscoped search across every document
--    must now pass that scope explicitly as its own uuid[] (e.g. every ready
--    document's id) -- there is no longer an implicit "null means all" path.
--
--    KNOWN BREAKING CHANGE, flagged for the caller's own review: as of this
--    migration, src/lib/retrieval/search.ts's retrieve() still passes
--    `null` for `filter` whenever `opts.documentIds` is empty/unset (its
--    global, cross-document search mode) -- see its lines around
--    `const filter = ... : null`. That call will now throw. Updating that
--    caller is a product decision (what should "search everything" resolve
--    to now?) deliberately left out of this migration/stage.
--
-- `security invoker` is made explicit (it was already Postgres's default
-- with no `security definer` clause) so the function keeps running with the
-- calling role's own table privileges -- it cannot be used to read anything
-- app_runtime couldn't already read via a plain SELECT, and it will
-- automatically respect RLS if that's added later without being rewritten.
--
-- EXECUTE is revoked from PUBLIC: CREATE FUNCTION grants EXECUTE to PUBLIC
-- by default unless told otherwise, and an audit of this database found
-- match_chunks had picked up exactly that default (see the Stage 1 PUBLIC
-- privilege audit). app_runtime gets its own explicit grant from
-- scripts/provision-app-runtime.mjs, so removing the PUBLIC grant changes
-- nothing for the application; it only closes an unintended, unnecessary
-- surface. (In practice no other role could have done much with it anyway
-- -- anon/authenticated have no table-level access to chunks/documents, so
-- the function would already fail past this call -- but the function should
-- not be PUBLIC-callable regardless.)
--
-- Same return schema and query body as 0001_init.sql -- only the signature's
-- default, the language/control-flow, the security mode, and EXECUTE's
-- PUBLIC grant changed.

drop function if exists match_chunks(vector, integer, uuid[]);

create function match_chunks (
  query_embedding      vector({{EMBEDDING_DIMENSIONS}}),
  match_count          integer,
  filter_document_ids  uuid[]
)
returns table (
  chunk_id       uuid,
  document_id    uuid,
  document_name  text,
  page           integer,
  chunk_index    integer,
  content        text,
  similarity     double precision
)
language plpgsql stable
security invoker
as $$
begin
  if filter_document_ids is null then
    raise exception
      'match_chunks: filter_document_ids must not be null -- pass an explicit uuid[] of document IDs to scope the search';
  end if;

  return query
  select
    c.id            as chunk_id,
    c.document_id,
    d.name          as document_name,
    c.page,
    c.chunk_index,
    c.content,
    1 - (c.embedding <=> query_embedding) as similarity
  from chunks c
  join documents d on d.id = c.document_id
  where d.status = 'ready'
    and c.document_id = any (filter_document_ids)
  order by c.embedding <=> query_embedding
  limit match_count;
end;
$$;

revoke execute on function match_chunks(vector, integer, uuid[]) from public;
