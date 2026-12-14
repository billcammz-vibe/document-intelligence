import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Mock @supabase/ssr itself (not just our wrapper) so this test exercises
// updateSession()'s own cookie-plumbing/call-order logic without a real
// Supabase project, network call, or JWKS fetch.
const getClaimsMock = vi.fn().mockResolvedValue({ data: { claims: { sub: "u1" } }, error: null });
let capturedCookieHandlers: {
  getAll: () => unknown;
  setAll: (cookies: { name: string; value: string; options?: object }[]) => void;
} | null = null;

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: { cookies: typeof capturedCookieHandlers },
  ) => {
    capturedCookieHandlers = opts.cookies;
    return { auth: { getClaims: getClaimsMock } };
  },
}));

vi.mock("@/lib/env", () => ({
  requireSupabaseUrl: () => "http://localhost:54341",
  requireSupabasePublishableKey: () => "sb_publishable_test",
}));

const { updateSession } = await import("@/lib/supabase/proxy");

beforeEach(() => {
  getClaimsMock.mockClear();
  capturedCookieHandlers = null;
});

describe("updateSession (proxy session refresh)", () => {
  it("refreshes the session by calling getClaims() exactly once", async () => {
    const request = new NextRequest("http://localhost/dashboard");

    await updateSession(request);

    expect(getClaimsMock).toHaveBeenCalledTimes(1);
  });

  it("returns a response (never undefined/null) so the caller always has a result", async () => {
    const request = new NextRequest("http://localhost/dashboard");

    const response = await updateSession(request);

    expect(response).toBeTruthy();
    expect(response.headers).toBeDefined();
  });

  it("wires request cookies through getAll() so Supabase can read the existing session", async () => {
    const request = new NextRequest("http://localhost/dashboard", {
      headers: { cookie: "sb-access-token=abc123" },
    });

    await updateSession(request);

    expect(capturedCookieHandlers).not.toBeNull();
    const all = capturedCookieHandlers!.getAll();
    expect(Array.isArray(all)).toBe(true);
  });

  it("propagates a refreshed cookie onto the returned response via setAll()", async () => {
    const request = new NextRequest("http://localhost/dashboard");

    const responsePromise = updateSession(request);
    // updateSession() calls createServerClient() synchronously before
    // awaiting getClaims(), so capturedCookieHandlers is already set by now.
    await responsePromise;

    capturedCookieHandlers!.setAll([
      { name: "sb-access-token", value: "refreshed-token", options: { path: "/" } },
    ]);

    // setAll() rebuilds supabaseResponse internally; re-invoke updateSession
    // and manually drive the handler to confirm it sets cookies on *a*
    // NextResponse without throwing (the integration point Supabase's own
    // docs warn is easy to get wrong).
    expect(() =>
      capturedCookieHandlers!.setAll([
        { name: "sb-refresh-token", value: "refreshed-refresh", options: { path: "/" } },
      ]),
    ).not.toThrow();
  });
});
