import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireUserMock = vi.fn();
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    requireUser: (...args: unknown[]) => requireUserMock(...args),
  };
});

const queryMock = vi.fn();
vi.mock("@/lib/db", () => ({
  queryAsUser: (...args: unknown[]) => queryMock(...args),
}));

const ingestPdfMock = vi.fn();
vi.mock("@/lib/ingestion/ingest", () => ({
  ingestPdf: (...args: unknown[]) => ingestPdfMock(...args),
  rowToSummary: (r: unknown) => r,
}));

const retrieveMock = vi.fn();
vi.mock("@/lib/retrieval/search", () => ({
  retrieve: (...args: unknown[]) => retrieveMock(...args),
}));
vi.mock("@/lib/generation/answer", () => ({
  generateAnswer: vi.fn().mockResolvedValue({ answer: "ok", citations: [], retrieved: [], answered: true }),
}));

const { UnauthorizedError } = await import("@/lib/auth");

const USER_A = { id: "a0000000-0000-4000-8000-000000000001" };
const USER_B = { id: "b0000000-0000-4000-8000-000000000002" };

beforeEach(() => {
  requireUserMock.mockReset();
  queryMock.mockReset();
  ingestPdfMock.mockReset();
  retrieveMock.mockReset();
});

describe("GET /api/documents", () => {
  it("returns 401 when unauthenticated", async () => {
    requireUserMock.mockRejectedValue(new UnauthorizedError());
    const { GET } = await import("@/app/api/documents/route");

    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("scopes the listing to the authenticated user's own documents", async () => {
    requireUserMock.mockResolvedValue(USER_A);
    queryMock.mockResolvedValue([]);
    const { GET } = await import("@/app/api/documents/route");

    await GET();

    const [ownerId, sql, params] = queryMock.mock.calls[0];
    expect(ownerId).toBe(USER_A.id);
    expect(sql).toMatch(/owner_id = \$1/);
    expect(params).toEqual([USER_A.id]);
  });
});

describe("DELETE /api/documents/[id]", () => {
  it("returns 401 when unauthenticated", async () => {
    requireUserMock.mockRejectedValue(new UnauthorizedError());
    const { DELETE } = await import("@/app/api/documents/[id]/route");

    const res = await DELETE(new Request("http://x"), {
      params: Promise.resolve({ id: "doc-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("deletes only when id AND owner_id both match — a wrong owner gets 404, not a leak", async () => {
    requireUserMock.mockResolvedValue(USER_B);
    queryMock.mockResolvedValue([]); // owner_id didn't match -> no rows returned
    const { DELETE } = await import("@/app/api/documents/[id]/route");

    const res = await DELETE(new Request("http://x"), {
      params: Promise.resolve({ id: "doc-owned-by-a" }),
    });

    expect(res.status).toBe(404);
    const [ownerId, sql, params] = queryMock.mock.calls[0];
    expect(ownerId).toBe(USER_B.id);
    expect(sql).toMatch(/owner_id = \$2/);
    expect(params).toEqual(["doc-owned-by-a", USER_B.id]);
  });

  it("succeeds when the authenticated user owns the document", async () => {
    requireUserMock.mockResolvedValue(USER_A);
    queryMock.mockResolvedValue([{ id: "doc-owned-by-a" }]);
    const { DELETE } = await import("@/app/api/documents/[id]/route");

    const res = await DELETE(new Request("http://x"), {
      params: Promise.resolve({ id: "doc-owned-by-a" }),
    });

    expect(res.status).toBe(204);
  });
});

describe("GET /api/documents/[id]/file", () => {
  it("returns 401 when unauthenticated", async () => {
    requireUserMock.mockRejectedValue(new UnauthorizedError());
    const { GET } = await import("@/app/api/documents/[id]/file/route");

    const res = await GET(new Request("http://x"), {
      params: Promise.resolve({ id: "doc-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 for another user's document instead of the file", async () => {
    requireUserMock.mockResolvedValue(USER_B);
    queryMock.mockResolvedValue([]); // join on owner_id found nothing for user B
    const { GET } = await import("@/app/api/documents/[id]/file/route");

    const res = await GET(new Request("http://x"), {
      params: Promise.resolve({ id: "doc-owned-by-a" }),
    });

    expect(res.status).toBe(404);
    const [ownerId, sql, params] = queryMock.mock.calls[0];
    expect(ownerId).toBe(USER_B.id);
    expect(sql).toMatch(/d\.owner_id = \$2/);
    expect(params).toEqual(["doc-owned-by-a", USER_B.id]);
  });
});

describe("POST /api/ingest", () => {
  it("returns 401 when unauthenticated", async () => {
    requireUserMock.mockRejectedValue(new UnauthorizedError());
    const { POST } = await import("@/app/api/ingest/route");

    const res = await POST(new Request("http://x", { method: "POST" }));
    expect(res.status).toBe(401);
  });

  it("stamps new documents with the authenticated user's id", async () => {
    requireUserMock.mockResolvedValue(USER_A);
    ingestPdfMock.mockResolvedValue({ id: "new-doc", status: "ready" });

    const form = new FormData();
    form.set("files", new File([new Uint8Array([1, 2, 3])], "a.pdf", { type: "application/pdf" }));
    const { POST } = await import("@/app/api/ingest/route");

    await POST(new Request("http://x", { method: "POST", body: form }));

    expect(ingestPdfMock).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: USER_A.id }),
    );
  });
});

describe("POST /api/query", () => {
  it("returns 401 when unauthenticated", async () => {
    requireUserMock.mockRejectedValue(new UnauthorizedError());
    const { POST } = await import("@/app/api/query/route");

    const res = await POST(
      new NextRequest("http://x", {
        method: "POST",
        body: JSON.stringify({ question: "what is this?" }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("passes the authenticated user's id to retrieve() — never a client-supplied id", async () => {
    requireUserMock.mockResolvedValue(USER_A);
    retrieveMock.mockResolvedValue([]);
    const { POST } = await import("@/app/api/query/route");

    await POST(
      new NextRequest("http://x", {
        method: "POST",
        body: JSON.stringify({ question: "what is this?", documentIds: [] }),
      }),
    );

    expect(retrieveMock).toHaveBeenCalledWith(
      "what is this?",
      USER_A.id,
      expect.objectContaining({ documentIds: [] }),
    );
  });
});
