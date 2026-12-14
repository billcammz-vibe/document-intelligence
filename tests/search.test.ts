import { describe, it, expect, vi, beforeEach } from "vitest";

// retrieve() depends on @/lib/db (which opens a real pg Pool and requires
// APP_DATABASE_URL at import time) and @/lib/embeddings (a real API call).
// Mock both so this stays a pure unit test of retrieve()'s own scoping
// logic -- it never touches a real database or embedding provider.
const queryMock = vi.fn();
vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => queryMock(...args),
  toVectorLiteral: (values: number[]) => `[${values.join(",")}]`,
}));

const embedMock = vi.fn();
vi.mock("@/lib/embeddings/index", () => ({
  getEmbeddingProvider: () => ({
    name: "mock",
    model: "mock-model",
    dimensions: 3,
    embed: (...args: unknown[]) => embedMock(...args),
  }),
}));

vi.mock("@/lib/env", () => ({
  env: { RETRIEVAL_TOP_K: 8 },
}));

const { retrieve } = await import("@/lib/retrieval/search");

const READY_DOC_A = "11111111-1111-1111-1111-111111111111";
const READY_DOC_B = "22222222-2222-2222-2222-222222222222";

const MATCH_ROW = {
  chunk_id: "c1",
  document_id: READY_DOC_A,
  document_name: "a.pdf",
  page: 1,
  chunk_index: 0,
  content: "hello",
  similarity: 0.9,
};

beforeEach(() => {
  queryMock.mockReset();
  embedMock.mockReset();
  embedMock.mockResolvedValue([[0.1, 0.2, 0.3]]);
});

describe("retrieve", () => {
  it("scopes to explicit document IDs without resolving ready documents", async () => {
    queryMock.mockResolvedValueOnce([MATCH_ROW]); // the match_chunks() call

    const result = await retrieve("question", { documentIds: [READY_DOC_A] });

    expect(queryMock).toHaveBeenCalledTimes(1); // no "ready documents" lookup
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toMatch(/match_chunks/);
    expect(params?.[2]).toEqual([READY_DOC_A]); // the explicit filter, verbatim
    expect(params?.[2]).not.toBeNull();
    expect(result).toEqual([
      {
        chunkId: "c1",
        documentId: READY_DOC_A,
        documentName: "a.pdf",
        page: 1,
        chunkIndex: 0,
        content: "hello",
        similarity: 0.9,
      },
    ]);
  });

  it("resolves every ready document's id when documentIds is absent", async () => {
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }, { id: READY_DOC_B }]) // ready-docs lookup
      .mockResolvedValueOnce([MATCH_ROW]); // match_chunks()

    await retrieve("question");

    expect(queryMock).toHaveBeenCalledTimes(2);
    const [readySql] = queryMock.mock.calls[0];
    expect(readySql).toMatch(/status = 'ready'/);

    const [matchSql, matchParams] = queryMock.mock.calls[1];
    expect(matchSql).toMatch(/match_chunks/);
    expect(matchParams?.[2]).toEqual([READY_DOC_A, READY_DOC_B]);
    expect(matchParams?.[2]).not.toBeNull();
  });

  it("resolves every ready document's id when documentIds is an empty array", async () => {
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }])
      .mockResolvedValueOnce([MATCH_ROW]);

    await retrieve("question", { documentIds: [] });

    expect(queryMock).toHaveBeenCalledTimes(2);
    const [, matchParams] = queryMock.mock.calls[1];
    expect(matchParams?.[2]).toEqual([READY_DOC_A]);
  });

  it("returns zero results without calling match_chunks when there are no ready documents", async () => {
    queryMock.mockResolvedValueOnce([]); // ready-docs lookup finds nothing

    const result = await retrieve("question");

    expect(result).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(1); // match_chunks() never called
    expect(embedMock).not.toHaveBeenCalled(); // no wasted embedding call either
  });

  it("never passes null as the match_chunks filter argument, scoped or unscoped", async () => {
    queryMock.mockResolvedValueOnce([{ id: READY_DOC_A }]).mockResolvedValueOnce([]);
    await retrieve("question");
    let matchParams = queryMock.mock.calls[1][1];
    expect(matchParams[2]).not.toBeNull();
    expect(Array.isArray(matchParams[2])).toBe(true);

    queryMock.mockReset();
    queryMock.mockResolvedValueOnce([]);
    await retrieve("question", { documentIds: [READY_DOC_B] });
    matchParams = queryMock.mock.calls[0][1];
    expect(matchParams[2]).not.toBeNull();
    expect(Array.isArray(matchParams[2])).toBe(true);
  });
});
