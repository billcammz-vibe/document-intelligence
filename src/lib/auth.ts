import "server-only";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export class UnauthorizedError extends Error {
  readonly status = 401;

  constructor(message = "Authentication required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export interface AuthenticatedUser {
  /** The verified subject ("sub") claim from the user's JWT — their Supabase Auth user id. */
  id: string;
}

/**
 * Verifies the caller's session and returns their authenticated user id.
 * Uses getClaims(), which verifies the JWT's signature (locally against
 * the project's cached JWKS, or against the Auth server for a symmetric
 * secret) rather than trusting the cookie's contents as-is — a forged or
 * tampered session cookie fails here instead of being silently accepted.
 *
 * Throws UnauthorizedError (status 401) on any missing, invalid, or
 * expired session, or if the verified claims don't carry a usable subject.
 * Never derive the caller's identity any other way (e.g. a client-supplied
 * user id in the request body) — only this verified value may be trusted.
 */
export async function requireUser(): Promise<AuthenticatedUser> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();

  const sub = data?.claims?.sub;
  if (error || typeof sub !== "string" || sub.length === 0) {
    throw new UnauthorizedError();
  }

  return { id: sub };
}

/**
 * Converts a requireUser() rejection into the 401 response every route
 * returns. Any other error is returned as `null` so the caller re-throws
 * it and its own 500 handling takes over — this only ever recognizes
 * UnauthorizedError.
 */
export function unauthorizedResponse(err: unknown): NextResponse | null {
  if (err instanceof UnauthorizedError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  return null;
}
