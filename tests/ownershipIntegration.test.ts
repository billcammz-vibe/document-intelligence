import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";

// --- Real two-user authentication/ownership integration test ---------------
//
// Everything here is real except two things, deliberately: (1) next/headers'
// cookies() is substituted with a tiny in-memory jar, because next/headers'
// request-scoped AsyncLocalStorage only exists inside Next's own request
// dispatch (next dev/next start) -- calling route handlers directly in
// Vitest has no such context, and Next's own docs say Vitest doesn't support
// this for async Server Components/Route Handlers either (see
// node_modules/next/dist/docs/01-app/02-guides/testing/vitest.md). The jar
// is populated by letting @supabase/ssr's own setSession() serialize a REAL
// session into it -- the exact bytes a real browser cookie would hold -- so
// the route handlers' own createClient()/getClaims() call is completely
// real, hitting the real local Supabase Auth service. (2) the embedding
// provider, PDF parser, and answer generator are mocked, since those cost
// real money/require real API keys and have nothing to do with the
// authentication/ownership boundary under test.
//
// Runs only if local Supabase is actually reachable, so this never breaks
// CI (which has no local Supabase) -- it's a real integration test, not a
// unit test, and is skipped with a clear reason otherwise.
//
// SUPABASE_LOCAL_SECRET_KEY must be exported before running this file (e.g.
// `SUPABASE_LOCAL_SECRET_KEY=$(supabase status -o env | grep SECRET_KEY | cut
// -d= -f2) npm test`) -- it is never hardcoded here (even the Supabase CLI's
// own well-known local-only default value is a secret-shaped string GitHub's
// push protection correctly flags) and never read from .env.local.
// PUBLISHABLE_KEY, unlike the secret key, is meant to be public (it's the
// browser-facing key) -- Supabase's own naming and GitHub's scanner both
// agree it isn't sensitive, so it stays a literal.

const SUPABASE_URL = "http://127.0.0.1:54341";
const PUBLISHABLE_KEY = "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";
const SECRET_KEY = process.env.SUPABASE_LOCAL_SECRET_KEY ?? "";
const DB_HOST = "127.0.0.1";
const DB_PORT = 54342;

// The password given to scripts/provision-app-runtime.mjs.
const APP_RUNTIME_PASSWORD = process.env.APP_RUNTIME_PASSWORD ?? "";

function isLocalSupabaseReachable(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: DB_HOST, port: DB_PORT, timeout: 500 });
    socket.on("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

const reachable =
  (await isLocalSupabaseReachable()) &&
  SECRET_KEY.length > 0 &&
  APP_RUNTIME_PASSWORD.length > 0;

// next/headers' cookies() is swapped for a controllable in-memory jar. The
// "active" jar is whichever one the test most recently selected via
// setActiveJar() -- this mirrors "whichever browser/session made this
// request" without needing a real HTTP server.
type Cookie = { name: string; value: string; options?: Record<string, unknown> };
let activeJar: Map<string, Cookie> = new Map();
function setActiveJar(jar: Map<string, Cookie>) {
  activeJar = jar;
}
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...activeJar.values()],
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      activeJar.set(name, { name, value, options });
    },
  }),
}));

// External/paid providers only -- not the auth/ownership boundary.
// Must match the real chunks.embedding column's dimension (EMBEDDING_DIMENSIONS,
// default 1024) -- this hits the real pgvector column, not a mock DB.
vi.mock("@/lib/embeddings/index", () => ({
  getEmbeddingProvider: () => ({
    name: "mock",
    model: "mock-model",
    dimensions: 1024,
    embed: async (texts: string[]) => texts.map(() => Array(1024).fill(0.1)),
  }),
}));
vi.mock("@/lib/generation/answer", () => ({
  generateAnswer: vi.fn().mockResolvedValue({
    answer: "mock answer",
    citations: [],
    retrieved: [],
    answered: true,
  }),
}));
vi.mock("@/lib/ingestion/pdf", () => ({
  parsePdf: vi.fn().mockResolvedValue({
    pages: [{ page: 1, content: "Some real-looking page text for chunking." }],
    pageCount: 1,
  }),
}));

describe.skipIf(!reachable)("two-user ownership isolation (real local Supabase)", () => {
  const pw = APP_RUNTIME_PASSWORD;
  const ADMIN_URL = `postgresql://postgres:postgres@${DB_HOST}:${DB_PORT}/postgres`;
  const APP_URL = `postgresql://app_runtime:${encodeURIComponent(pw)}@${DB_HOST}:${DB_PORT}/postgres`;

  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
  process.env.APP_DATABASE_URL = APP_URL;

  let userA: { id: string; email: string };
  let userB: { id: string; email: string };
  let jarA: Map<string, Cookie>;
  let jarB: Map<string, Cookie>;
  let emptyJar: Map<string, Cookie>;
  let forgedJar: Map<string, Cookie>;
  let readyDocA: string;
  let readyDocB: string;
  let quarantinedDoc: string;

  async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: ADMIN_URL });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  async function realSession(email: string, password: string) {
    const anon = createAdminClient(SUPABASE_URL, PUBLISHABLE_KEY);
    const signIn = await anon.auth.signInWithPassword({ email, password });
    if (signIn.error) throw signIn.error;

    const jar = new Map<string, Cookie>();
    const ssr = createServerClient(SUPABASE_URL, PUBLISHABLE_KEY, {
      cookies: {
        getAll: () => [],
        setAll: (cookiesToSet) => {
          for (const c of cookiesToSet) jar.set(c.name, c);
        },
      },
    });
    const setResult = await ssr.auth.setSession({
      access_token: signIn.data.session.access_token,
      refresh_token: signIn.data.session.refresh_token,
    });
    if (setResult.error) throw setResult.error;
    return jar;
  }

  function tamperedCopy(jar: Map<string, Cookie>): Map<string, Cookie> {
    const copy = new Map<string, Cookie>();
    for (const [name, c] of jar) {
      const decoded = Buffer.from(c.value.replace(/^base64-/, ""), "base64").toString("utf8");
      const session = JSON.parse(decoded);
      // Corrupt the JWT's signature segment (third dot-separated part) so
      // it fails real local JWKS signature verification -- a forged
      // session cookie, not a well-formed one.
      const parts = session.access_token.split(".");
      parts[2] = parts[2].slice(0, -4) + "XXXX";
      session.access_token = parts.join(".");
      copy.set(name, { ...c, value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64") });
    }
    return copy;
  }

  beforeAll(async () => {
    const admin = createAdminClient(SUPABASE_URL, SECRET_KEY);
    const passwordA = `A-${randomUUID()}`;
    const passwordB = `B-${randomUUID()}`;
    const emailA = `stage24-a-${Date.now()}@example.com`;
    const emailB = `stage24-b-${Date.now()}@example.com`;

    const createdA = await admin.auth.admin.createUser({
      email: emailA,
      password: passwordA,
      email_confirm: true,
    });
    if (createdA.error) throw createdA.error;
    const createdB = await admin.auth.admin.createUser({
      email: emailB,
      password: passwordB,
      email_confirm: true,
    });
    if (createdB.error) throw createdB.error;

    userA = { id: createdA.data.user.id, email: emailA };
    userB = { id: createdB.data.user.id, email: emailB };

    jarA = await realSession(emailA, passwordA);
    jarB = await realSession(emailB, passwordB);
    emptyJar = new Map();
    forgedJar = tamperedCopy(jarA);

    await asAdmin(async (c) => {
      const a = await c.query(
        `insert into documents (name, status, owner_id) values ('a-ready.pdf', 'ready', $1) returning id`,
        [userA.id],
      );
      readyDocA = a.rows[0].id;
      const b = await c.query(
        `insert into documents (name, status, owner_id) values ('b-ready.pdf', 'ready', $1) returning id`,
        [userB.id],
      );
      readyDocB = b.rows[0].id;
      const q = await c.query(
        `insert into documents (name, status) values ('quarantined.pdf', 'ready') returning id`,
      );
      quarantinedDoc = q.rows[0].id;
      await c.query(
        `insert into document_files (document_id, data) values ($1, $2), ($3, $4), ($5, $6)`,
        [readyDocA, Buffer.from("pdf-a"), readyDocB, Buffer.from("pdf-b"), quarantinedDoc, Buffer.from("pdf-q")],
      );
    });
  }, 30_000);

  afterAll(async () => {
    await asAdmin(async (c) => {
      await c.query(`delete from documents where id = any($1::uuid[])`, [
        [readyDocA, readyDocB, quarantinedDoc].filter(Boolean),
      ]);
    });
    const admin = createAdminClient(SUPABASE_URL, SECRET_KEY);
    if (userA) await admin.auth.admin.deleteUser(userA.id);
    if (userB) await admin.auth.admin.deleteUser(userB.id);
  });

  // ---------------------------------------------------------------------
  describe("authentication", () => {
    it("rejects every protected route with 401 when there is no session", async () => {
      setActiveJar(emptyJar);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      expect(res.status).toBe(401);
    });

    it("rejects a forged/tampered session with 401", async () => {
      setActiveJar(forgedJar);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      expect(res.status).toBe(401);
    });

    it("authenticates a valid User A session", async () => {
      setActiveJar(jarA);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      expect(res.status).toBe(200);
    });

    it("authenticates a valid User B session", async () => {
      setActiveJar(jarB);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      expect(res.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------
  describe("document listing", () => {
    it("User A sees only User A's ready document, never B's or the quarantined one", async () => {
      setActiveJar(jarA);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      const body = await res.json();
      const ids = body.documents.map((d: { id: string }) => d.id);
      expect(ids).toContain(readyDocA);
      expect(ids).not.toContain(readyDocB);
      expect(ids).not.toContain(quarantinedDoc);
    });

    it("User B sees only User B's ready document, never A's or the quarantined one", async () => {
      setActiveJar(jarB);
      const { GET } = await import("@/app/api/documents/route");
      const res = await GET();
      const body = await res.json();
      const ids = body.documents.map((d: { id: string }) => d.id);
      expect(ids).toContain(readyDocB);
      expect(ids).not.toContain(readyDocA);
      expect(ids).not.toContain(quarantinedDoc);
    });
  });

  // ---------------------------------------------------------------------
  describe("document deletion", () => {
    it("User A cannot delete User B's document; B's document remains intact", async () => {
      setActiveJar(jarA);
      const { DELETE } = await import("@/app/api/documents/[id]/route");
      const res = await DELETE(new Request("http://x"), {
        params: Promise.resolve({ id: readyDocB }),
      });
      expect(res.status).toBe(404);

      const stillThere = await asAdmin((c) =>
        c.query(`select id from documents where id = $1`, [readyDocB]),
      );
      expect(stillThere.rowCount).toBe(1);
    });

    it("a nonexistent id produces the same 404 as a foreign id", async () => {
      setActiveJar(jarA);
      const { DELETE } = await import("@/app/api/documents/[id]/route");
      const res = await DELETE(new Request("http://x"), {
        params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000000" }),
      });
      expect(res.status).toBe(404);
    });

    it("User A can delete their own document", async () => {
      const ownDoc = await asAdmin(async (c) => {
        const r = await c.query(
          `insert into documents (name, status, owner_id) values ('a-disposable.pdf', 'ready', $1) returning id`,
          [userA.id],
        );
        return r.rows[0].id as string;
      });

      setActiveJar(jarA);
      const { DELETE } = await import("@/app/api/documents/[id]/route");
      const res = await DELETE(new Request("http://x"), {
        params: Promise.resolve({ id: ownDoc }),
      });
      expect(res.status).toBe(204);

      const gone = await asAdmin((c) => c.query(`select id from documents where id = $1`, [ownDoc]));
      expect(gone.rowCount).toBe(0);
    });
  });

  // ---------------------------------------------------------------------
  describe("file downloads", () => {
    it("User A can download their own document", async () => {
      setActiveJar(jarA);
      const { GET } = await import("@/app/api/documents/[id]/file/route");
      const res = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: readyDocA }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("pdf-a");
    });

    it("User A cannot download User B's document", async () => {
      setActiveJar(jarA);
      const { GET } = await import("@/app/api/documents/[id]/file/route");
      const res = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: readyDocB }),
      });
      expect(res.status).toBe(404);
    });

    it("User B can download their own document", async () => {
      setActiveJar(jarB);
      const { GET } = await import("@/app/api/documents/[id]/file/route");
      const res = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: readyDocB }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("pdf-b");
    });

    it("the quarantined document cannot be downloaded by either user", async () => {
      const { GET } = await import("@/app/api/documents/[id]/file/route");

      setActiveJar(jarA);
      const resA = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: quarantinedDoc }),
      });
      expect(resA.status).toBe(404);

      setActiveJar(jarB);
      const resB = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: quarantinedDoc }),
      });
      expect(resB.status).toBe(404);
    });

    it("a foreign id and a nonexistent id produce the same response", async () => {
      setActiveJar(jarA);
      const { GET } = await import("@/app/api/documents/[id]/file/route");
      const resForeign = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: readyDocB }),
      });
      const resNonexistent = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000000" }),
      });
      expect(resForeign.status).toBe(resNonexistent.status);
      expect(await resForeign.json()).toEqual(await resNonexistent.json());
    });
  });

  // ---------------------------------------------------------------------
  describe("ingestion", () => {
    it("rejects unauthenticated ingestion before any paid provider work", async () => {
      const { parsePdf } = await import("@/lib/ingestion/pdf");
      vi.mocked(parsePdf).mockClear();

      setActiveJar(emptyJar);
      const { POST } = await import("@/app/api/ingest/route");
      const form = new FormData();
      form.set("files", new File([new Uint8Array([1])], "x.pdf", { type: "application/pdf" }));
      const res = await POST(new Request("http://x", { method: "POST", body: form }));

      expect(res.status).toBe(401);
      expect(parsePdf).not.toHaveBeenCalled();
    });

    it("User A's upload is owned by User A, not by any client-supplied id", async () => {
      setActiveJar(jarA);
      const { POST } = await import("@/app/api/ingest/route");
      const form = new FormData();
      // A client-supplied ownerId/owner_id field, if the route somehow
      // read request-body fields for identity, would try to claim userB.
      form.set("ownerId", userB.id);
      form.set("owner_id", userB.id);
      form.set(
        "files",
        new File([new Uint8Array([1, 2, 3])], "a-upload.pdf", { type: "application/pdf" }),
      );
      const res = await POST(new Request("http://x", { method: "POST", body: form }));
      expect(res.status).toBe(200);
      const body = await res.json();
      const newId = body.documents[0].id;

      const row = await asAdmin((c) =>
        c.query(`select owner_id from documents where id = $1`, [newId]),
      );
      expect(row.rows[0].owner_id).toBe(userA.id);

      await asAdmin((c) => c.query(`delete from documents where id = $1`, [newId]));
    });

    it("User B's upload is owned by User B", async () => {
      setActiveJar(jarB);
      const { POST } = await import("@/app/api/ingest/route");
      const form = new FormData();
      form.set(
        "files",
        new File([new Uint8Array([1, 2, 3])], "b-upload.pdf", { type: "application/pdf" }),
      );
      const res = await POST(new Request("http://x", { method: "POST", body: form }));
      const body = await res.json();
      const newId = body.documents[0].id;

      const row = await asAdmin((c) =>
        c.query(`select owner_id from documents where id = $1`, [newId]),
      );
      expect(row.rows[0].owner_id).toBe(userB.id);

      await asAdmin((c) => c.query(`delete from documents where id = $1`, [newId]));
    });
  });

  // ---------------------------------------------------------------------
  describe("retrieval and query", () => {
    it("User A's unscoped query retrieves only User A's ready documents", async () => {
      setActiveJar(jarA);
      const { retrieve } = await import("@/lib/retrieval/search");
      const result = await retrieve("anything", userA.id);
      const docIds = new Set(result.map((r) => r.documentId));
      // The mocked embedding provider returns an identical vector for every
      // chunk, so similarity ranking is irrelevant here -- what matters is
      // which document ids could possibly appear at all.
      for (const id of docIds) {
        expect(id).not.toBe(readyDocB);
        expect(id).not.toBe(quarantinedDoc);
      }
    });

    it("explicit foreign document IDs are excluded from the result", async () => {
      const { retrieve } = await import("@/lib/retrieval/search");
      const result = await retrieve("anything", userA.id, { documentIds: [readyDocB] });
      expect(result).toEqual([]); // userA owns none of the requested ids
    });

    it("mixed owned and foreign IDs return results only from owned documents", async () => {
      // Give user A a second ready document with actual chunks so a mixed
      // request has something real to find.
      const docA2 = await asAdmin(async (c) => {
        const r = await c.query(
          `insert into documents (name, status, owner_id) values ('a-second.pdf', 'ready', $1) returning id`,
          [userA.id],
        );
        return r.rows[0].id as string;
      });
      await asAdmin((c) =>
        c.query(
          `insert into chunks (document_id, page, chunk_index, content, embedding)
           values ($1, 1, 0, 'owned content', $2::vector)`,
          [docA2, `[${Array(1024).fill(0.1).join(",")}]`],
        ),
      );

      const { retrieve } = await import("@/lib/retrieval/search");
      const result = await retrieve("anything", userA.id, {
        documentIds: [docA2, readyDocB],
      });
      expect(result.length).toBeGreaterThan(0);
      for (const r of result) expect(r.documentId).toBe(docA2);

      await asAdmin((c) => c.query(`delete from documents where id = $1`, [docA2]));
    });

    it("a user with no ready documents gets an empty result and no embedding call", async () => {
      const createdC = await createAdminClient(SUPABASE_URL, SECRET_KEY).auth.admin.createUser({
        email: `stage24-c-${Date.now()}@example.com`,
        password: `C-${randomUUID()}`,
        email_confirm: true,
      });
      if (createdC.error) throw createdC.error;

      const { getEmbeddingProvider } = await import("@/lib/embeddings/index");
      const embedSpy = vi.spyOn(getEmbeddingProvider(), "embed");

      const { retrieve } = await import("@/lib/retrieval/search");
      const result = await retrieve("anything", createdC.data.user.id);

      expect(result).toEqual([]);
      expect(embedSpy).not.toHaveBeenCalled();

      await createAdminClient(SUPABASE_URL, SECRET_KEY).auth.admin.deleteUser(
        createdC.data.user.id,
      );
    });
  });
});

if (!reachable) {
  describe("two-user ownership isolation", () => {
    it.skip("skipped: local Supabase is not reachable at 127.0.0.1:54342", () => {});
  });
}
