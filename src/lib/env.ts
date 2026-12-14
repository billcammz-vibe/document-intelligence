import "server-only";
import { z } from "zod";

/**
 * Environment is parsed leniently so the dev server and UI always boot. API
 * keys are optional here; the ingestion and query paths assert what they need
 * (see `requireApiKey`) and surface a clear error if it's missing.
 */
const schema = z.object({
  // Privileged connection — schema migrations and role/grant provisioning
  // only (scripts/migrate.mjs, scripts/provision-app-runtime.mjs). The
  // running application never uses this; see APP_DATABASE_URL below.
  DATABASE_URL: z.string().optional(),

  // Restricted connection the application pool actually uses — the
  // app_runtime role, scoped to exactly the tables/function it needs (see
  // db/migrations and scripts/provision-app-runtime.mjs).
  APP_DATABASE_URL: z.string().optional(),

  // Supabase Auth — the project URL and its public ("publishable") key.
  // These are intentionally public (NEXT_PUBLIC_*, inlined into the browser
  // bundle); they authorize nothing on their own without a verified user
  // session. Never put the service-role/secret key here or anywhere it
  // could reach browser code.
  NEXT_PUBLIC_SUPABASE_URL: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().optional(),

  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-sonnet-5"),

  EMBEDDING_PROVIDER: z.enum(["voyage", "openai"]).default("voyage"),
  VOYAGE_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default("voyage-3.5"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1024),

  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
  CHUNK_SIZE: z.coerce.number().int().positive().default(1000),
  CHUNK_OVERLAP: z.coerce.number().int().nonnegative().default(150),
});

export const env = schema.parse(process.env);

export function requireDatabaseUrl(): string {
  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env.local and point it at a pgvector-capable Postgres.",
    );
  }
  return env.DATABASE_URL;
}

/**
 * The connection the running application actually uses. Deliberately does
 * NOT fall back to DATABASE_URL — that's the privileged migration/admin
 * connection, and silently using it here would undo the whole point of
 * having a separate, restricted app_runtime role.
 */
export function requireAppDatabaseUrl(): string {
  if (!env.APP_DATABASE_URL) {
    throw new Error(
      "APP_DATABASE_URL is not set. This must be the restricted app_runtime " +
        "connection string, not DATABASE_URL (which is for migrations/admin " +
        "scripts only) — see scripts/provision-app-runtime.mjs and .env.example.",
    );
  }
  return env.APP_DATABASE_URL;
}

export function requireSupabaseUrl(): string {
  if (!env.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL is not set — add it to .env.local (see .env.example).",
    );
  }
  return env.NEXT_PUBLIC_SUPABASE_URL;
}

export function requireSupabasePublishableKey(): string {
  if (!env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set — add it to .env.local (see .env.example).",
    );
  }
  return env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
}

export function requireAnthropicKey(): string {
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set — add it to .env.local.");
  }
  return env.ANTHROPIC_API_KEY;
}
