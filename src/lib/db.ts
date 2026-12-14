import "server-only";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
import { requireAppDatabaseUrl } from "@/lib/env";
import { resolveSsl } from "@/lib/dbSsl.mjs";

// Reuse a single pool across hot reloads in dev.
const globalForDb = globalThis as unknown as { __pgPool?: Pool };

// The restricted app_runtime connection — DATABASE_URL (privileged) is for
// scripts/migrate.mjs and scripts/provision-app-runtime.mjs only, never for
// the running application pool.
const connectionString = requireAppDatabaseUrl();

// Local Postgres runs without TLS; hosted providers (Supabase, Neon, …) require
// it and present a publicly-trusted certificate, so the default
// `rejectUnauthorized: true` (ssl: true) verifies it correctly — no CA pin
// needed, and disabling verification would defeat TLS's MITM protection.
const ssl = resolveSsl(connectionString);

export const pool: Pool =
  globalForDb.__pgPool ?? new Pool({ connectionString, ssl, max: 10 });

if (process.env.NODE_ENV !== "production") globalForDb.__pgPool = pool;

export async function query<T = Record<string, unknown>>(
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const res = await pool.query(text, params as never);
  return res.rows as T[];
}

/** Run `fn` inside a transaction, committing on success and rolling back on throw. */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

const ownerIdSchema = z.string().uuid();

/**
 * Run `text` inside a transaction that first sets `app.current_user_id` for
 * the duration of that transaction only (`set local`, via `set_config(...,
 * true)`, never a bare `set`) so it can never leak into a later request that
 * reuses the same pooled connection. Both the context-setting statement and
 * `text` run on the same transaction client — never a second pooled
 * connection — so there is no window where `text` could run before the
 * context is established, and no way for one to land on a different
 * physical connection than the other.
 *
 * `ownerId` is validated as a UUID *before* a pooled connection is ever
 * acquired — an invalid value never reaches the database. It must always be
 * the id `requireUser()` returned for the authenticated caller; this helper
 * has no way to know where its caller got `ownerId` from and does not
 * authenticate it itself, so never pass through a request-body-supplied id.
 *
 * `app.current_user_id` is an application-set session variable, not a
 * cryptographically authenticated database identity — Postgres does not
 * verify that the value matches any real user, only that it was set by
 * whoever currently holds the `app_runtime` connection. It is meaningful
 * only insofar as the application sets it correctly (from `requireUser()`,
 * never from untrusted input), and it offers no protection whatsoever
 * against arbitrary SQL executed under the shared `app_runtime` role — it
 * narrows what rows a correctly-scoped query (or, once added, an RLS policy)
 * will see, nothing more.
 *
 * Once Row-Level Security policies exist, they will read this via
 * `current_setting('app.current_user_id', true)`. Note a real, verified
 * Postgres quirk: a never-touched connection reports this as a true `NULL`,
 * but once *any* transaction on that pooled connection has set it, it
 * reverts to an empty string `''` (not `NULL`) after commit/rollback, not
 * just once but for that connection's whole remaining life. Policies must
 * therefore read it as `nullif(current_setting('app.current_user_id', true),
 * '')::uuid` — never a bare cast — so both states fail closed (no match)
 * instead of the empty-string state throwing a cast error. See
 * `tests/dbQueryAsUser.test.ts` for a live demonstration against this local
 * instance.
 *
 * No RLS policies reference this setting yet (see Stage 2.5 of the ownership
 * hardening plan) — this helper is pure plumbing with no behavior change
 * until policies are added in a later stage.
 */
export async function queryAsUser<T = Record<string, unknown>>(
  ownerId: string,
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const parsedOwnerId = ownerIdSchema.parse(ownerId);
  return withTransaction(async (client) => {
    await client.query("select set_config('app.current_user_id', $1, true)", [
      parsedOwnerId,
    ]);
    const res = await client.query(text, params as never);
    return res.rows as T[];
  });
}

/**
 * Like `withTransaction`, but first sets `app.current_user_id` for the
 * transaction (see `queryAsUser`'s doc comment for the full rationale, the
 * verified empty-string-after-touch Postgres quirk, and the required
 * `nullif(...)` read pattern — all identical here). Use this instead of
 * `queryAsUser` when a single ownership-sensitive request needs more than
 * one statement sharing the same transaction (e.g. a batched insert
 * followed by an update) — `fn` receives the same client both the context
 * statement and every statement it issues ran on.
 */
export async function withTransactionAsUser<T>(
  ownerId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const parsedOwnerId = ownerIdSchema.parse(ownerId);
  return withTransaction(async (client) => {
    await client.query("select set_config('app.current_user_id', $1, true)", [
      parsedOwnerId,
    ]);
    return fn(client);
  });
}

/** pgvector wants a bracketed, comma-separated literal: [0.1,0.2,...] */
export function toVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}
