import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createClient as createAdminClient } from "@supabase/supabase-js";

// --- Stage 2.5.3: the RLS proof ---------------------------------------------
//
// Every prior stage (2.2-2.5.2) proved the *application's own* owner_id
// filters work. This file proves something different and more important:
// that the database itself blocks cross-user access even when the
// application-level filter is deliberately removed from the SQL text. Every
// query below connects as app_runtime directly via `pg` (not through
// src/lib/db.ts or any route) and most deliberately omit any owner_id/join
// condition that would normally scope them -- if RLS weren't enforcing
// anything, these would return every row regardless of whose it is.
//
// Real integration test against local Supabase; skipped cleanly (not
// failed) when unreachable, same pattern as the other DB integration tests.
//
// SUPABASE_LOCAL_SECRET_KEY must be exported before running this file (e.g.
// `SUPABASE_LOCAL_SECRET_KEY=$(supabase status -o env | grep SECRET_KEY | cut
// -d= -f2) npm test`) -- it is never hardcoded here (even the Supabase CLI's
// own well-known local-only default value is a secret-shaped string GitHub's
// push protection correctly flags) and never read from .env.local.

const DB_HOST = "127.0.0.1";
const DB_PORT = 54342;
const SUPABASE_URL = "http://127.0.0.1:54341";
const SECRET_KEY = process.env.SUPABASE_LOCAL_SECRET_KEY ?? "";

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

describe.skipIf(!reachable)("RLS policies (real local Supabase, app_runtime role)", () => {
  const pw = APP_RUNTIME_PASSWORD;
  const ADMIN_URL = `postgresql://postgres:postgres@${DB_HOST}:${DB_PORT}/postgres`;
  const APP_URL = `postgresql://app_runtime:${encodeURIComponent(pw)}@${DB_HOST}:${DB_PORT}/postgres`;

  let ownerA: string;
  let ownerB: string;
  let docA: string;
  let docB: string;
  let quarantinedDoc: string;
  let chunkA: string;
  let chunkB: string;
  let cascadeDoc: string;
  const ZERO_VECTOR = `[${Array(1024).fill(0).join(",")}]`;

  async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: ADMIN_URL });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  // A bare, standalone app_runtime connection -- not the app's pool, not
  // queryAsUser() -- so each test controls exactly what runs on it and in
  // what order, with full visibility into whether RLS alone (not an app
  // filter) is what's doing the blocking.
  async function asAppRuntime<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  async function setContext(c: pg.Client, ownerId: string) {
    await c.query("select set_config('app.current_user_id', $1, true)", [ownerId]);
  }

  beforeAll(async () => {
    // documents.owner_id references auth.users(id) -- these must be real
    // Supabase Auth users, not arbitrary UUIDs, or the insert below fails
    // its foreign key constraint.
    const admin = createAdminClient(SUPABASE_URL, SECRET_KEY);
    const emailA = `rls-a-${randomUUID()}@example.com`;
    const emailB = `rls-b-${randomUUID()}@example.com`;
    const { data: userA, error: errA } = await admin.auth.admin.createUser({
      email: emailA,
      password: randomUUID(),
      email_confirm: true,
    });
    if (errA) throw errA;
    const { data: userB, error: errB } = await admin.auth.admin.createUser({
      email: emailB,
      password: randomUUID(),
      email_confirm: true,
    });
    if (errB) throw errB;
    ownerA = userA.user.id;
    ownerB = userB.user.id;

    await asAdmin(async (c) => {
      await c.query("begin");
      const a = await c.query(
        `insert into documents (name, byte_size, status, owner_id) values ('a.pdf', 1, 'ready', $1) returning id`,
        [ownerA],
      );
      docA = a.rows[0].id;
      const b = await c.query(
        `insert into documents (name, byte_size, status, owner_id) values ('b.pdf', 1, 'ready', $1) returning id`,
        [ownerB],
      );
      docB = b.rows[0].id;
      const q = await c.query(
        `insert into documents (name, byte_size, status, owner_id) values ('q.pdf', 1, 'ready', null) returning id`,
      );
      quarantinedDoc = q.rows[0].id;

      await c.query(
        `insert into document_files (document_id, data) values ($1, $2), ($3, $4), ($5, $6)`,
        [docA, Buffer.from("a"), docB, Buffer.from("b"), quarantinedDoc, Buffer.from("q")],
      );

      const ca = await c.query(
        `insert into chunks (document_id, page, chunk_index, content, embedding) values ($1, 1, 0, 'chunk a', $2::vector) returning id`,
        [docA, ZERO_VECTOR],
      );
      chunkA = ca.rows[0].id;
      const cb = await c.query(
        `insert into chunks (document_id, page, chunk_index, content, embedding) values ($1, 1, 0, 'chunk b', $2::vector) returning id`,
        [docB, ZERO_VECTOR],
      );
      chunkB = cb.rows[0].id;

      // A separate, dedicated fixture for the cascade-delete test below --
      // kept apart from docA/docB so deleting it doesn't disturb any other
      // test's fixtures.
      const cd = await c.query(
        `insert into documents (name, byte_size, status, owner_id) values ('cascade.pdf', 1, 'ready', $1) returning id`,
        [ownerA],
      );
      cascadeDoc = cd.rows[0].id;
      await c.query(`insert into document_files (document_id, data) values ($1, $2)`, [
        cascadeDoc,
        Buffer.from("cascade"),
      ]);
      await c.query(
        `insert into pages (document_id, page, content) values ($1, 1, 'cascade page')`,
        [cascadeDoc],
      );
      await c.query(
        `insert into chunks (document_id, page, chunk_index, content, embedding) values ($1, 1, 0, 'cascade chunk', $2::vector)`,
        [cascadeDoc, ZERO_VECTOR],
      );

      await c.query("commit");
    });
  });

  afterAll(async () => {
    await asAdmin((c) =>
      c.query(`delete from documents where id = any($1::uuid[])`, [
        [docA, docB, quarantinedDoc, cascadeDoc],
      ]),
    );
    const admin = createAdminClient(SUPABASE_URL, SECRET_KEY);
    await admin.auth.admin.deleteUser(ownerA);
    await admin.auth.admin.deleteUser(ownerB);
  });

  it("a never-touched connection sees zero rows on a bare, unfiltered select", async () => {
    await asAppRuntime(async (c) => {
      const res = await c.query("select * from documents");
      expect(res.rows.length).toBe(0);
    });
  });

  it("RLS alone (no owner_id WHERE clause at all) returns only the current user's documents row", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerA);
      // Deliberately no `where owner_id = ...` -- if RLS weren't enforcing
      // this, every document (A's, B's, and the quarantined one) would
      // come back.
      const res = await c.query<{ id: string }>("select * from documents");
      await c.query("commit");

      const ids = res.rows.map((r) => r.id);
      expect(ids).toContain(docA);
      expect(ids).not.toContain(docB);
      expect(ids).not.toContain(quarantinedDoc);
    });
  });

  it("RLS alone scopes document_files and chunks the same way, via the documents join", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerB);
      const files = await c.query<{ document_id: string }>("select * from document_files");
      const chunks = await c.query<{ id: string }>("select * from chunks");
      await c.query("commit");

      expect(files.rows.map((r) => r.document_id)).toEqual([docB]);
      expect(chunks.rows.map((r) => r.id)).toEqual([chunkB]);
    });
  });

  it("the quarantined (owner_id is null) document is invisible under every real user's context", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerA);
      const asA = await c.query<{ id: string }>("select id from documents where id = $1", [
        quarantinedDoc,
      ]);
      await c.query("commit");
      expect(asA.rows).toEqual([]);
    });

    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerB);
      const asB = await c.query<{ id: string }>("select id from documents where id = $1", [
        quarantinedDoc,
      ]);
      await c.query("commit");
      expect(asB.rows).toEqual([]);
    });
  });

  it("rejects an insert that claims a different owner than the current context (with check)", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerA);
      await expect(
        c.query(
          `insert into documents (name, byte_size, status, owner_id) values ('x.pdf', 1, 'ready', $1)`,
          [ownerB],
        ),
      ).rejects.toThrow(/row-level security/i);
      await c.query("rollback");
    });
  });

  it("match_chunks() (security invoker) drops a foreign chunk id even if the filter array wrongly included it", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerA);
      // Simulates a hypothetical app-level bug: the filter wrongly includes
      // B's document id alongside A's own. RLS must still strip B's chunk
      // out of match_chunks()'s result -- the function is security invoker,
      // so it runs with app_runtime's own (RLS-constrained) privileges.
      const res = await c.query<{ chunk_id: string }>(
        `select * from match_chunks($1::vector, 10, $2::uuid[])`,
        [ZERO_VECTOR, [docA, docB]],
      );
      await c.query("commit");

      const ids = res.rows.map((r) => r.chunk_id);
      expect(ids).toContain(chunkA);
      expect(ids).not.toContain(chunkB);
    });
  });

  // --- Stage 2.5.4: the cascade-delete-under-RLS risk --------------------
  // document_files/pages/chunks all have `on delete cascade` to documents,
  // and all three now carry an RLS policy of their own that authorizes
  // access via a join back to documents.owner_id. Nothing prior to this
  // stage actually confirmed a cascade still deletes those child rows once
  // the parent (and the children) are RLS-protected -- Stage 2.4's own
  // delete test only checked the documents row itself disappeared. This
  // runs the exact SQL the real DELETE route issues (queryAsUser's
  // set_config preamble, then `delete from documents where id=$1 and
  // owner_id=$2`), then checks via an admin (RLS-bypassing) connection
  // whether the child rows are actually gone -- not just the parent.
  it("a real app-level delete (through RLS) cascades to document_files, pages, and chunks -- not just the documents row", async () => {
    await asAppRuntime(async (c) => {
      await c.query("begin");
      await setContext(c, ownerA);
      const res = await c.query(
        `delete from documents where id = $1 and owner_id = $2 returning id`,
        [cascadeDoc, ownerA],
      );
      expect(res.rows).toHaveLength(1);
      await c.query("commit");
    });

    await asAdmin(async (c) => {
      const doc = await c.query("select id from documents where id = $1", [cascadeDoc]);
      const files = await c.query("select 1 from document_files where document_id = $1", [
        cascadeDoc,
      ]);
      const pages = await c.query("select 1 from pages where document_id = $1", [cascadeDoc]);
      const chunks = await c.query("select 1 from chunks where document_id = $1", [cascadeDoc]);

      expect(doc.rows).toEqual([]);
      expect(files.rows).toEqual([]);
      expect(pages.rows).toEqual([]);
      expect(chunks.rows).toEqual([]);
    });
  });
});
