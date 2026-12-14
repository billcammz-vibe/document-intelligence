import { describe, it, expect } from "vitest";
import { normalizeWhitespace } from "@/lib/ingestion/pdf";

describe("normalizeWhitespace", () => {
  it("collapses runs of spaces and tabs", () => {
    expect(normalizeWhitespace("a   b\t\tc")).toBe("a b c");
  });

  it("normalizes CRLF to LF", () => {
    expect(normalizeWhitespace("a\r\nb\rc")).toBe("a\nb\nc");
  });

  it("collapses 3+ blank lines down to one blank line", () => {
    expect(normalizeWhitespace("a\n\n\n\n\nb")).toBe("a\n\nb");
  });

  it("trims each line and the whole string", () => {
    expect(normalizeWhitespace("  a  \n  b  \n")).toBe("a\nb");
  });

  it("handles an empty page", () => {
    expect(normalizeWhitespace("")).toBe("");
  });
});
