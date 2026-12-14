import { createBrowserClient } from "@supabase/ssr";

/**
 * Browser-side Supabase client. Uses the public URL + publishable key only
 * (NEXT_PUBLIC_*, inlined into the client bundle) — never the service-role
 * key. Authorizes nothing by itself; every server-side check re-verifies
 * the session via requireUser(), it never trusts this client's state.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
}
