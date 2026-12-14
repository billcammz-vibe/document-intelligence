import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { requireSupabaseUrl, requireSupabasePublishableKey } from "@/lib/env";

/**
 * Refreshes the Supabase session cookie on every request. This is what
 * keeps users signed in — without it, Server Components would each try to
 * refresh the same expiring token themselves and users get randomly
 * logged out. Called from the top-level proxy.ts (Next.js 16's renamed
 * middleware.ts) on every matched request.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    requireSupabaseUrl(),
    requireSupabasePublishableKey(),
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not run any logic between createServerClient() and getClaims() —
  // per Supabase's own warning, that is exactly what causes users to be
  // randomly signed out. getClaims() verifies the JWT (not a plain cookie
  // read) and refreshes it first if it's close to expiring.
  await supabase.auth.getClaims();

  // Must return this exact object (or a copy carrying its cookies) — a
  // fresh NextResponse without them drops the refreshed session and signs
  // the user out on their next request.
  return supabaseResponse;
}
