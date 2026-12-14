import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js 16 renamed middleware.ts -> proxy.ts (export `proxy`, not
// `middleware`). Proxy defaults to the Node.js runtime here (no `runtime`
// config is settable on this file as of Next 16 — setting one throws).
export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match every request path except static assets and the favicon, so
     * the session refreshes on every real page/API request without
     * wasting a Supabase call on files that never touch auth.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
