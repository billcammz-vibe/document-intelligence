import { describe, it, expect } from "vitest";
import { resolveSsl, isLocalHost } from "@/lib/dbSsl.mjs";

describe("resolveSsl", () => {
  it("treats localhost as local — no TLS", () => {
    expect(resolveSsl("postgresql://user:pw@localhost:5432/db")).toBe(false);
  });

  it("treats 127.0.0.1 as local — no TLS", () => {
    expect(resolveSsl("postgresql://user:pw@127.0.0.1:5432/db")).toBe(false);
  });

  it("treats ::1 as local — no TLS", () => {
    expect(resolveSsl("postgresql://user:pw@[::1]:5432/db")).toBe(false);
  });

  it("requires verified TLS for a real hosted hostname (Supabase pooler)", () => {
    expect(
      resolveSsl(
        "postgresql://postgres.ref:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toBe(true);
  });

  it("does NOT treat localhost.example.com as local (exact-hostname match only)", () => {
    expect(resolveSsl("postgresql://user:pw@localhost.example.com:5432/db")).toBe(
      true,
    );
  });

  it("does NOT treat 127.0.0.1.example.com as local (exact-hostname match only)", () => {
    expect(
      resolveSsl("postgresql://user:pw@127.0.0.1.example.com:5432/db"),
    ).toBe(true);
  });

  it("forces verified TLS for localhost when sslmode=require is explicit", () => {
    expect(
      resolveSsl("postgresql://user:pw@localhost:5432/db?sslmode=require"),
    ).toBe(true);
  });

  it("fails closed to verified TLS on an unparseable connection string", () => {
    expect(resolveSsl("not a url")).toBe(true);
  });
});

describe("isLocalHost", () => {
  it("is true for localhost, 127.0.0.1, and ::1", () => {
    expect(isLocalHost("postgresql://u:p@localhost:5432/db")).toBe(true);
    expect(isLocalHost("postgresql://u:p@127.0.0.1:5432/db")).toBe(true);
    expect(isLocalHost("postgresql://u:p@[::1]:5432/db")).toBe(true);
  });

  it("is true for a local supabase port even with sslmode=require set", () => {
    // Unlike resolveSsl, provisioning safety cares only about where the
    // server is, not the connection's TLS intent.
    expect(
      isLocalHost("postgresql://postgres:postgres@127.0.0.1:54342/postgres?sslmode=require"),
    ).toBe(true);
  });

  it("is false for a real remote hostname", () => {
    expect(
      isLocalHost("postgresql://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres"),
    ).toBe(false);
  });

  it("is false for a lookalike hostname", () => {
    expect(isLocalHost("postgresql://u:p@localhost.example.com:5432/db")).toBe(
      false,
    );
  });

  it("is false (never assumed local) on an unparseable connection string", () => {
    expect(isLocalHost("not a url")).toBe(false);
  });
});
