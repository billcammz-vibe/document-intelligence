import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { requireSupabaseUrl, requireSupabasePublishableKey } from "@/lib/env";

/**
 * Server-side Supabase client for Server Components and Route Handlers.
 * Reads/writes the session cookie via Next's cookies() API. The `setAll`
 * write can be called from a Server Component (which can't set cookies) —
 * that's expected and safe to ignore there, because proxy.ts already
 * refreshes the session on every request before this runs.
 */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(requireSupabaseUrl(), requireSupabasePublishableKey(), {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // Called from a Server Component — fine, proxy.ts refreshes the
          // session for every request that matters.
        }
      },
    },
  });
}
