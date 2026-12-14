import { describe, it, expect, vi, beforeEach } from "vitest";

// requireUser() depends on @/lib/supabase/server, which opens a real
// Supabase client against next/headers' cookies() — mock it so this stays
// a pure unit test of requireUser()'s own verification logic. No hosted
// service, no real credentials, no network call.
const getClaimsMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: (...args: unknown[]) => getClaimsMock(...args) },
  }),
}));

const { requireUser, UnauthorizedError } = await import("@/lib/auth");

beforeEach(() => {
  getClaimsMock.mockReset();
});

describe("requireUser", () => {
  it("rejects with 401 when there is no session at all", async () => {
    // getClaims() on a request with no session cookie: no error, no claims.
    getClaimsMock.mockResolvedValue({ data: { claims: null }, error: null });

    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });
  });

  it("rejects with 401 on an invalid session (getClaims returns an error)", async () => {
    getClaimsMock.mockResolvedValue({
      data: null,
      error: { message: "invalid JWT signature" },
    });

    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("rejects with 401 on an expired session (getClaims returns an expiry error)", async () => {
    getClaimsMock.mockResolvedValue({
      data: null,
      error: { message: "JWT expired" },
    });

    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("returns the verified user id for a valid session", async () => {
    getClaimsMock.mockResolvedValue({
      data: { claims: { sub: "11111111-1111-1111-1111-111111111111", exp: 9999999999 } },
      error: null,
    });

    const user = await requireUser();
    expect(user).toEqual({ id: "11111111-1111-1111-1111-111111111111" });
  });

  it("rejects when claims are present but carry no usable subject", async () => {
    getClaimsMock.mockResolvedValue({
      data: { claims: { exp: 9999999999 } }, // no `sub`
      error: null,
    });

    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("rejects when sub is present but empty", async () => {
    getClaimsMock.mockResolvedValue({
      data: { claims: { sub: "" } },
      error: null,
    });

    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("never trusts a client-supplied id — only the verified claims' sub is used", async () => {
    // Even if something upstream stashed a different id anywhere getClaims()
    // could see it, requireUser() only ever reads data.claims.sub.
    getClaimsMock.mockResolvedValue({
      data: { claims: { sub: "verified-id", userSuppliedId: "attacker-id" } },
      error: null,
    });

    const user = await requireUser();
    expect(user.id).toBe("verified-id");
  });
});
