// Idempotent provisioning for the restricted `app_runtime` Postgres role.
//
//   DATABASE_URL=<privileged admin connection> \
//   APP_RUNTIME_PASSWORD=<chosen password> \
//   node scripts/provision-app-runtime.mjs
//
// Deliberately does NOT load .env.local (unlike scripts/migrate.mjs) — this
// is an occasional, administrative action, and its connection string must
// be supplied explicitly each time so it's never accidentally run against
// whatever happens to be configured in a dotenv file. The password is read
// from an env var only — it is never hardcoded, logged, or written to any
// file by this script.
//
// Safe to rerun: role creation and every grant below are idempotent. If the
// role already exists with unexpectedly elevated privileges or unexpected
// role memberships, this script reports the discrepancy and exits without
// changing anything — it never "fixes" an existing role by weakening it.
import pg from "pg";
import { isLocalHost, resolveSsl } from "../src/lib/dbSsl.mjs";

const { DATABASE_URL, APP_RUNTIME_PASSWORD } = process.env;

if (!DATABASE_URL) {
  console.error(
    "DATABASE_URL is not set — pass the privileged admin connection string explicitly.",
  );
  process.exit(1);
}
if (!APP_RUNTIME_PASSWORD) {
  console.error(
    "APP_RUNTIME_PASSWORD is not set — choose a password for the app_runtime " +
      "role and pass it explicitly as an env var. Never hardcode it.",
  );
  process.exit(1);
}

// Required safety gate for this stage: never run administrative SQL
// against anything that isn't positively a local connection.
if (!isLocalHost(DATABASE_URL)) {
  console.error(
    "Refusing to run: DATABASE_URL does not resolve to a positively-local " +
      "host (localhost / 127.0.0.1 / ::1). This script is local-only for now.",
  );
  process.exit(1);
}

const ROLE = "app_runtime";
const TABLES = {
  documents: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  document_files: ["SELECT", "INSERT"],
  // INSERT only — the app never SELECTs from `pages` directly (verified by
  // inspection; no `select ... from pages` exists anywhere in src/).
  pages: ["INSERT"],
  // SELECT is required here not because app code queries `chunks` directly
  // (it doesn't — the only read path is match_chunks()), but because that
  // function is SECURITY INVOKER and needs it under the calling role.
  chunks: ["SELECT", "INSERT"],
};

function escapeLiteral(s) {
  return s.replace(/'/g, "''");
}

const client = new pg.Client({
  connectionString: DATABASE_URL,
  ssl: resolveSsl(DATABASE_URL),
});
await client.connect();

try {
  const { rows: existing } = await client.query(
    `select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin
     from pg_roles where rolname = $1`,
    [ROLE],
  );

  if (existing.length > 0) {
    const r = existing[0];
    const unsafe =
      r.rolsuper || r.rolcreatedb || r.rolcreaterole || r.rolreplication || r.rolbypassrls;
    if (unsafe) {
      console.error(
        `✗ Role "${ROLE}" already exists with unexpectedly elevated privileges — ` +
          `not touching it. Found: ${JSON.stringify(r)}`,
      );
      process.exit(1);
    }

    const { rows: memberships } = await client.query(
      `select r2.rolname as member_of
       from pg_auth_members m
       join pg_roles r1 on r1.oid = m.member
       join pg_roles r2 on r2.oid = m.roleid
       where r1.rolname = $1`,
      [ROLE],
    );
    if (memberships.length > 0) {
      console.error(
        `✗ Role "${ROLE}" already exists with unexpected role memberships — ` +
          `not touching it. Found: ${memberships.map((m) => m.member_of).join(", ")}`,
      );
      process.exit(1);
    }

    console.log(`→ Role "${ROLE}" already exists with safe attributes — updating password only.`);
    await client.query(
      `alter role ${ROLE} password '${escapeLiteral(APP_RUNTIME_PASSWORD)}'`,
    );
  } else {
    console.log(`→ Creating role "${ROLE}"…`);
    await client.query(`
      create role ${ROLE} with
        login
        password '${escapeLiteral(APP_RUNTIME_PASSWORD)}'
        nosuperuser
        nocreatedb
        nocreaterole
        noreplication
        nobypassrls
        connection limit 10
    `);
  }

  console.log("→ Granting database/schema connectivity…");
  const { rows: dbRows } = await client.query("select current_database() as db");
  await client.query(`grant connect on database "${dbRows[0].db}" to ${ROLE}`);
  await client.query(`grant usage on schema public to ${ROLE}`);

  console.log("→ Granting exactly the table privileges the application uses…");
  for (const [table, privs] of Object.entries(TABLES)) {
    await client.query(`grant ${privs.join(", ")} on table public.${table} to ${ROLE}`);
  }

  console.log("→ Granting execute on match_chunks()…");
  await client.query(
    `grant execute on function public.match_chunks(vector, integer, uuid[]) to ${ROLE}`,
  );

  console.log("→ Granting execute on current_app_user_id() (RLS helper)…");
  const { rows: helperExists } = await client.query(
    `select 1 from pg_proc where proname = 'current_app_user_id'`,
  );
  if (helperExists.length > 0) {
    await client.query(
      `grant execute on function public.current_app_user_id() to ${ROLE}`,
    );
  } else {
    console.log(
      "  (current_app_user_id() not yet migrated — skipping; re-run after applying 0004_enable_rls.sql)",
    );
  }

  console.log("→ Explicitly denying auth/storage schema access (defense in depth)…");
  for (const schema of ["auth", "storage"]) {
    const { rows: schemaExists } = await client.query(
      "select 1 from pg_namespace where nspname = $1",
      [schema],
    );
    if (schemaExists.length > 0) {
      await client.query(`revoke all on schema ${schema} from ${ROLE}`);
    }
  }

  console.log(`✓ app_runtime provisioned. Password not printed.`);
} finally {
  await client.end();
}
