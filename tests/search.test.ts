import { describe, it, expect, vi, beforeEach } from "vitest";

// retrieve() depends on @/lib/db (which opens a real pg Pool and requires
// APP_DATABASE_URL at import time) and @/lib/embeddings (a real API call).
// Mock both so this stays a pure unit test of retrieve()'s own scoping
// logic -- it never touches a real database or embedding provider.
const queryMock = vi.fn();
vi.mock("@/lib/db", () => ({
  queryAsUser: (...args: unknown[]) => queryMock(...args),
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

const OWNER_A = "a0000000-0000-4000-8000-000000000001";
const OWNER_B = "b0000000-0000-4000-8000-000000000002";
const READY_DOC_A = "11111111-1111-1111-1111-111111111111";
const READY_DOC_B = "22222222-2222-2222-2222-222222222222";
const OTHER_OWNER_DOC = "33333333-3333-3333-3333-333333333333";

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
  it("scopes explicit document IDs to ones the caller actually owns", async () => {
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }]) // ownership-intersection query
      .mockResolvedValueOnce([MATCH_ROW]); // match_chunks()

    const result = await retrieve("question", OWNER_A, { documentIds: [READY_DOC_A] });

    expect(queryMock).toHaveBeenCalledTimes(2);
    const [ownOwnerId, ownSql, ownParams] = queryMock.mock.calls[0];
    expect(ownOwnerId).toBe(OWNER_A);
    expect(ownSql).toMatch(/owner_id = \$1/);
    expect(ownParams).toEqual([OWNER_A, [READY_DOC_A]]);

    const [matchOwnerId, matchSql, matchParams] = queryMock.mock.calls[1];
    expect(matchOwnerId).toBe(OWNER_A);
    expect(matchSql).toMatch(/match_chunks/);
    expect(matchParams?.[2]).toEqual([READY_DOC_A]);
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

  it("silently drops a requested document id the caller does not own", async () => {
    // Caller asks for both their own doc and someone else's; the
    // ownership-intersection query only returns the one they actually own.
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }])
      .mockResolvedValueOnce([MATCH_ROW]);

    await retrieve("question", OWNER_A, {
      documentIds: [READY_DOC_A, OTHER_OWNER_DOC],
    });

    const [, , matchParams] = queryMock.mock.calls[1];
    expect(matchParams?.[2]).toEqual([READY_DOC_A]);
    expect(matchParams?.[2]).not.toContain(OTHER_OWNER_DOC);
  });

  it("resolves every ready document this owner holds when documentIds is absent", async () => {
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }, { id: READY_DOC_B }]) // ready-docs lookup
      .mockResolvedValueOnce([MATCH_ROW]); // match_chunks()

    await retrieve("question", OWNER_A);

    expect(queryMock).toHaveBeenCalledTimes(2);
    const [readyOwnerId, readySql, readyParams] = queryMock.mock.calls[0];
    expect(readyOwnerId).toBe(OWNER_A);
    expect(readySql).toMatch(/status = 'ready'/);
    expect(readySql).toMatch(/owner_id = \$1/);
    expect(readyParams).toEqual([OWNER_A]);

    const [, matchSql, matchParams] = queryMock.mock.calls[1];
    expect(matchSql).toMatch(/match_chunks/);
    expect(matchParams?.[2]).toEqual([READY_DOC_A, READY_DOC_B]);
  });

  it("resolves every ready owned document when documentIds is an empty array", async () => {
    queryMock
      .mockResolvedValueOnce([{ id: READY_DOC_A }])
      .mockResolvedValueOnce([MATCH_ROW]);

    await retrieve("question", OWNER_A, { documentIds: [] });

    expect(queryMock).toHaveBeenCalledTimes(2);
    const [, , matchParams] = queryMock.mock.calls[1];
    expect(matchParams?.[2]).toEqual([READY_DOC_A]);
  });

  it("returns zero results without calling match_chunks when the owner has no ready documents", async () => {
    queryMock.mockResolvedValueOnce([]); // ready-docs lookup finds nothing

    const result = await retrieve("question", OWNER_A);

    expect(result).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(1); // match_chunks() never called
    expect(embedMock).not.toHaveBeenCalled(); // no wasted embedding call either
  });

  it("returns zero results when every requested id belongs to someone else", async () => {
    queryMock.mockResolvedValueOnce([]); // ownership-intersection finds nothing owned

    const result = await retrieve("question", OWNER_B, {
      documentIds: [OTHER_OWNER_DOC],
    });

    expect(result).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(embedMock).not.toHaveBeenCalled();
  });

  it("never passes null as the match_chunks filter argument, scoped or unscoped", async () => {
    queryMock.mockResolvedValueOnce([{ id: READY_DOC_A }]).mockResolvedValueOnce([]);
    await retrieve("question", OWNER_A);
    let matchParams = queryMock.mock.calls[1][2];
    expect(matchParams[2]).not.toBeNull();
    expect(Array.isArray(matchParams[2])).toBe(true);

    queryMock.mockReset();
    queryMock.mockResolvedValueOnce([{ id: READY_DOC_B }]).mockResolvedValueOnce([]);
    await retrieve("question", OWNER_A, { documentIds: [READY_DOC_B] });
    matchParams = queryMock.mock.calls[1][2];
    expect(matchParams[2]).not.toBeNull();
    expect(Array.isArray(matchParams[2])).toBe(true);
  });
});
