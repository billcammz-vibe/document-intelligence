// Shared TLS-verification policy for every Postgres connection in this app
// (the app pool in db.ts, the migration script, and the standalone health
// check) — one place decides what counts as "local", so the three call
// sites can never drift from each other or reintroduce the bug this fixes.
//
// Plain .mjs (not .ts): scripts/migrate.mjs runs under plain `node`, with no
// TypeScript loader, so it can only import a real JS module. TypeScript
// consumes this fine too (allowJs is on in tsconfig.json).

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Resolve the `ssl` option for a `pg` Client/Pool from a connection string.
 * Only an *exact* hostname match counts as local — "localhost.example.com"
 * and "127.0.0.1.example.com" are real, remote hosts and must get verified
 * TLS, which a substring/word-boundary regex match would have missed.
 * `sslmode=require` always forces verified TLS, even for a literal local
 * hostname, matching the connection string's own stated intent.
 */
export function resolveSsl(connectionString) {
  let hostname;
  let sslmode;
  try {
    const url = new URL(connectionString);
    hostname = url.hostname.toLowerCase();
    sslmode = url.searchParams.get("sslmode");
  } catch {
    // Unparseable connection string — fail closed to verified TLS rather
    // than guessing it might be local.
    return true;
  }

  if (sslmode === "require") return true;
  return !LOCAL_HOSTS.has(hostname);
}
