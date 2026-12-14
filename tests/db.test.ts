import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

// --- queryAsUser: mocked-pg unit tests ------------------------------------
//
// These exercise the structural guarantees without a real database: UUID
// validation happens before any connection is touched, the context-setting
// statement and the caller's query run on the exact same client, in that
// order, and ordinary query()/withTransaction() behavior is untouched. The
// GUC-revert quirk, cross-user leak check, and concurrency are verified for
// real against local Supabase in tests/dbQueryAsUser.test.ts instead --
// mocking the DB boundary there would hide the one thing worth proving.

const ORIGINAL_ENV = { ...process.env };

function makeFakeClient() {
  const calls: { sql: string; params?: unknown[] }[] = [];
  return {
    calls,
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [{ ok: true }] };
    }),
    release: vi.fn(),
  };
}

describe("queryAsUser / query / withTransaction (mocked pg)", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV, APP_DATABASE_URL: "postgresql://app_runtime@127.0.0.1/postgres" };
    // db.ts caches its Pool on globalThis across hot reloads in dev -- that
    // cache is real `globalThis`, not the module registry, so
    // vi.resetModules() alone does not clear it. Without this, every test
    // after the first would silently reuse the first test's mocked Pool
    // instance instead of the fresh one vi.doMock sets up below.
    delete (globalThis as unknown as { __pgPool?: unknown }).__pgPool;
  });

  async function loadDbWithFakePool() {
    const fakeClient = makeFakeClient();
    const connect = vi.fn(async () => fakeClient);
    const poolQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      fakeClient.calls.push({ sql, params });
      return { rows: [{ ok: true }] };
    });

    vi.doMock("pg", () => ({
      default: {
        Pool: vi.fn().mockImplementation(() => ({
          connect,
          query: poolQuery,
        })),
      },
      Pool: vi.fn().mockImplementation(() => ({
        connect,
        query: poolQuery,
      })),
    }));

    const db = await import("@/lib/db");
    return { db, fakeClient, connect, poolQuery };
  }

  it("rejects an invalid UUID before acquiring any pooled connection", async () => {
    const { db, connect } = await loadDbWithFakePool();

    await expect(db.queryAsUser("not-a-uuid", "select 1")).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects a request-body-shaped non-UUID string (e.g. an email) the same way", async () => {
    const { db, connect } = await loadDbWithFakePool();

    await expect(db.queryAsUser("attacker@example.com", "select 1")).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });

  it("runs the context-set and the caller's query on the exact same client, context first", async () => {
    const { db, fakeClient, connect } = await loadDbWithFakePool();

    await db.queryAsUser("d95ec0d5-36f6-4c85-9cfb-e4c817493812", "select * from documents");

    // Exactly one connection acquired for the whole call -- never a second
    // pooled connection for the supplied query.
    expect(connect).toHaveBeenCalledTimes(1);

    // begin, set_config, the supplied query, commit -- all on fakeClient.query.
    const sqlCalls = fakeClient.query.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls[0]).toBe("begin");
    expect(sqlCalls[1]).toMatch(/set_config/);
    expect(sqlCalls[2]).toBe("select * from documents");
    expect(sqlCalls[3]).toBe("commit");
  });

  it("never interpolates the owner id into SQL text -- it is always a bound parameter", async () => {
    const { db, fakeClient } = await loadDbWithFakePool();
    const ownerId = "3efadc43-24f0-4191-b874-7f94ddb88a76";

    await db.queryAsUser(ownerId, "select 1");

    const setConfigCall = fakeClient.query.mock.calls.find((c) =>
      (c[0] as string).includes("set_config"),
    );
    expect(setConfigCall?.[0]).not.toContain(ownerId);
    expect(setConfigCall?.[1]).toEqual([ownerId]);
  });

  it("commits on success", async () => {
    const { db, fakeClient } = await loadDbWithFakePool();

    await db.queryAsUser("233acf3e-1782-4aae-8772-7d07bea58d34", "select 1");

    const sqlCalls = fakeClient.query.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls).toContain("commit");
    expect(sqlCalls).not.toContain("rollback");
    expect(fakeClient.release).toHaveBeenCalledTimes(1);
  });

  it("rolls back when the supplied query throws, and still releases the client", async () => {
    const fakeClient = makeFakeClient();
    fakeClient.query = vi.fn(async (sql: string) => {
      if (sql === "begin" || sql.includes("set_config")) return { rows: [] };
      if (sql === "boom") throw new Error("query failed");
      return { rows: [] };
    });
    const connect = vi.fn(async () => fakeClient);

    vi.doMock("pg", () => ({
      default: { Pool: vi.fn().mockImplementation(() => ({ connect, query: vi.fn() })) },
      Pool: vi.fn().mockImplementation(() => ({ connect, query: vi.fn() })),
    }));

    const db = await import("@/lib/db");
    await expect(
      db.queryAsUser("047876fb-aa49-4476-bd93-22fdfed70c4e", "boom"),
    ).rejects.toThrow("query failed");

    const sqlCalls = fakeClient.query.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls).toContain("rollback");
    expect(sqlCalls).not.toContain("commit");
    expect(fakeClient.release).toHaveBeenCalledTimes(1);
  });

  it("plain query() still delegates straight to the pool, unchanged", async () => {
    const { db, poolQuery, connect } = await loadDbWithFakePool();

    await db.query("select * from documents where id = $1", ["x"]);

    expect(poolQuery).toHaveBeenCalledWith("select * from documents where id = $1", ["x"]);
    // query() never opens a transaction/connect() -- unchanged from before.
    expect(connect).not.toHaveBeenCalled();
  });

  it("withTransaction() still runs begin/commit around the callback, unchanged", async () => {
    const { db, fakeClient } = await loadDbWithFakePool();

    const result = await db.withTransaction(async (client) => {
      await client.query("select 42");
      return 42;
    });

    expect(result).toBe(42);
    const sqlCalls = fakeClient.query.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls).toEqual(["begin", "select 42", "commit"]);
  });
});
