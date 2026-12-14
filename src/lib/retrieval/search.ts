import "server-only";
import { queryAsUser, toVectorLiteral } from "@/lib/db";
import { env } from "@/lib/env";
import { getEmbeddingProvider } from "@/lib/embeddings/index";
import type { RetrievedChunk } from "@/types";

interface MatchRow {
  chunk_id: string;
  document_id: string;
  document_name: string;
  page: number;
  chunk_index: number;
  content: string;
  similarity: number;
}

export interface RetrieveOptions {
  documentIds?: string[];
  topK?: number;
}

/**
 * match_chunks() rejects a null filter (it must always be scoped to an
 * explicit set of document IDs). When the caller didn't ask to scope to
 * specific documents, resolve "search everything" to every ready
 * document the caller owns -- never another owner's documents, and never
 * a quarantined (owner_id is null) one.
 */
async function allReadyDocumentIds(ownerId: string): Promise<string[]> {
  const rows = await queryAsUser<{ id: string }>(
    ownerId,
    `select id from documents where status = 'ready' and owner_id = $1`,
    [ownerId],
  );
  return rows.map((r) => r.id);
}

/**
 * A caller-supplied documentIds array is never trusted as-is -- it's
 * intersected against what this owner actually has, so a stale or
 * someone-else's id is silently dropped rather than either leaking
 * whether it exists or being honored.
 */
async function ownedDocumentIds(ownerId: string, candidateIds: string[]): Promise<string[]> {
  const rows = await queryAsUser<{ id: string }>(
    ownerId,
    `select id from documents where owner_id = $1 and id = any($2::uuid[])`,
    [ownerId, candidateIds],
  );
  return rows.map((r) => r.id);
}

/** Embed the question and pull the top-k most similar chunks, scoped to the caller's own documents. */
export async function retrieve(
  question: string,
  ownerId: string,
  opts: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  const topK = opts.topK ?? env.RETRIEVAL_TOP_K;
  const filter =
    opts.documentIds && opts.documentIds.length > 0
      ? await ownedDocumentIds(ownerId, opts.documentIds)
      : await allReadyDocumentIds(ownerId);

  // No documents to search (global retrieval with nothing yet marked
  // ready/owned, or every requested id was someone else's/nonexistent).
  // match_chunks() requires a non-null filter and an empty uuid[] would
  // just return zero rows anyway — skip the call (and the embedding API
  // call) entirely rather than relying on that.
  if (filter.length === 0) return [];

  const provider = getEmbeddingProvider();
  const [vector] = await provider.embed([question], "query");

  const rows = await queryAsUser<MatchRow>(
    ownerId,
    `select * from match_chunks($1::vector, $2, $3::uuid[])`,
    [toVectorLiteral(vector), topK, filter],
  );

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    documentName: r.document_name,
    page: r.page,
    chunkIndex: r.chunk_index,
    content: r.content,
    similarity: Number(r.similarity),
  }));
}
