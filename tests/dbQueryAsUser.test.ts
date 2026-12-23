import { describe, it, expect, beforeAll } from "vitest";
import net from "node:net";
import { randomUUID } from "node:crypto";

// --- Stage 2.5.1: queryAsUser() GUC plumbing, no RLS policies yet ----------
//
// Real integration test against local Supabase (app_runtime role), not
// mocked at the DB boundary -- this is exactly the thing being verified: that
// `set_config('app.current_user_id', $1, true)` is genuinely transaction-
// scoped ("set local" semantics) and never leaks across the pooled
// connection to an unrelated later call. Skipped cleanly (not failed) when no
// local Supabase is reachable, same pattern as ownershipIntegration.test.ts.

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
  (await isLocalSupabaseReachable()) && APP_RUNTIME_PASSWORD.length > 0;

describe.skipIf(!reachable)("queryAsUser (real local Supabase, app_runtime role)", () => {
  let query: (typeof import("@/lib/db"))["query"];
  let queryAsUser: (typeof import("@/lib/db"))["queryAsUser"];

  beforeAll(async () => {
    const pw = APP_RUNTIME_PASSWORD;
    process.env.APP_DATABASE_URL = `postgresql://app_runtime:${encodeURIComponent(pw)}@${DB_HOST}:${DB_PORT}/postgres`;

    const db = await import("@/lib/db");
    query = db.query;
    queryAsUser = db.queryAsUser;
  });

  // Must run first, before anything else touches a pooled connection: a
  // freshly connected client genuinely has no placeholder for this custom
  // GUC, so current_setting(..., true) is a true NULL -- see the next test
  // for what happens once it has been touched even once.
  it("is null on a plain query() over a connection that was never touched", async () => {
    const rows = await query<{ val: string | null }>(
      "select current_setting('app.current_user_id', true) as val",
    );
    expect(rows[0].val).toBeNull();
  });

  it("makes the setting readable inside the same call via current_setting", async () => {
    const id = randomUUID();
    const rows = await queryAsUser<{ val: string }>(
      id,
      "select current_setting('app.current_user_id', true) as val",
    );
    expect(rows[0].val).toBe(id);
  });

  // --- Discovered Postgres behavior, not an assumption ----------------------
  // Probed directly against this local instance (app_runtime role): once a
  // pooled connection's custom GUC has been set via `set_config(name, val,
  // true)` inside a transaction even once, committing or rolling back that
  // transaction does NOT revert it to NULL -- it reverts to an empty string
  // '', permanently for the rest of that physical connection's life. This
  // matters because the pool caps at 10 connections and reuses them
  // constantly, so in practice almost every connection becomes "touched"
  // quickly. A bare `current_setting(..., true)::uuid` cast would then throw
  // `invalid input syntax for type uuid: ""` on every later unscoped query
  // that happens to land on a touched connection -- not a graceful
  // fail-closed, a hard error. The safe pattern any future RLS policy (or
  // other reader of this setting) MUST use is
  // `nullif(current_setting('app.current_user_id', true), '')::uuid`, which
  // treats "never touched" (NULL) and "touched then reset" ('') identically
  // and fails closed (no match) in both, with no cast error either way.
  it("reverts to '' (not null) on commit once a connection has been touched -- callers must use nullif(...,'') before casting", async () => {
    const id = randomUUID();
    await queryAsUser(id, "select 1");

    const naive = await query<{ val: string | null }>(
      "select current_setting('app.current_user_id', true) as val",
    );
    expect(naive[0].val).toBe("");

    const safe = await query<{ val: string | null }>(
      "select nullif(current_setting('app.current_user_id', true), '') as val",
    );
    expect(safe[0].val).toBeNull();
  });

  it("does not leak one user's id into another queryAsUser call on the same reused connection", async () => {
    const idA = randomUUID();
    const idB = randomUUID();

    const rowsA = await queryAsUser<{ val: string }>(
      idA,
      "select current_setting('app.current_user_id', true) as val",
    );
    expect(rowsA[0].val).toBe(idA);

    const rowsB = await queryAsUser<{ val: string }>(
      idB,
      "select current_setting('app.current_user_id', true) as val",
    );
    expect(rowsB[0].val).toBe(idB);
  });

  it("keeps concurrent requests for different users from observing each other's context", async () => {
    // Real concurrency, not sequential awaits: each transaction sleeps
    // briefly between setting its context and reading it back, so all five
    // are genuinely in flight on separate pooled connections at once (pool
    // max is 10) when the race would matter, proving the transaction-local
    // scoping holds under real overlap, not just in sequence.
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const results = await Promise.all(
      ids.map((id) =>
        queryAsUser<{ val: string }>(
          id,
          "select current_setting('app.current_user_id', true) as val from pg_sleep(0.05)",
        ),
      ),
    );
    results.forEach((rows, i) => {
      expect(rows[0].val).toBe(ids[i]);
    });
  });

  it("rolls back the setting along with the rest of the transaction on error", async () => {
    const id = randomUUID();
    await expect(
      queryAsUser(id, "select 1/0"), // division by zero -> forces a rollback
    ).rejects.toThrow();

    // Per the discovered behavior above: once touched, the safe (nullif)
    // read is what must be null -- the naive read is '' here too.
    const after = await query<{ val: string | null }>(
      "select nullif(current_setting('app.current_user_id', true), '') as val",
    );
    expect(after[0].val).toBeNull();
  });
});
