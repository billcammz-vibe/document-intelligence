import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const ORIGINAL_ENV = { ...process.env };

describe("requireAppDatabaseUrl", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("throws a clear configuration error when unset — never falls back to DATABASE_URL", async () => {
    process.env.DATABASE_URL = "postgresql://privileged_admin@host/db";
    delete process.env.APP_DATABASE_URL;

    const { requireAppDatabaseUrl } = await import("@/lib/env");
    expect(() => requireAppDatabaseUrl()).toThrow(/APP_DATABASE_URL is not set/);
  });

  it("returns APP_DATABASE_URL, distinct from the privileged DATABASE_URL", async () => {
    process.env.DATABASE_URL = "postgresql://privileged_admin@host/db";
    process.env.APP_DATABASE_URL = "postgresql://app_runtime@host/db";

    const { requireAppDatabaseUrl } = await import("@/lib/env");
    expect(requireAppDatabaseUrl()).toBe("postgresql://app_runtime@host/db");
  });
});
