import { describe, it, expect } from "vitest";
import { chunkPages, type ChunkOptions } from "@/lib/ingestion/chunk";
import type { ParsedPage } from "@/lib/ingestion/pdf";

const opts: ChunkOptions = { size: 40, overlap: 10 };

describe("chunkPages", () => {
  it("never spans a page break — each chunk's content stays within its source page's characters", () => {
    const pages: ParsedPage[] = [
      { page: 1, content: "A".repeat(60) },
      { page: 2, content: "B".repeat(60) },
    ];
    const chunks = chunkPages(pages, opts);
    expect(chunks.some((c) => c.page === 1)).toBe(true);
    expect(chunks.some((c) => c.page === 2)).toBe(true);
    for (const c of chunks) {
      const other = c.page === 1 ? "B" : "A";
      expect(c.content.includes(other)).toBe(false);
    }
  });

  it("drops a blank page entirely", () => {
    const pages: ParsedPage[] = [
      { page: 1, content: "   \n  " },
      { page: 2, content: "real content here that is long enough to keep" },
    ];
    const chunks = chunkPages(pages, opts);
    expect(chunks.every((c) => c.page === 2)).toBe(true);
  });

  it("drops fragments under 20 characters (stray page numbers etc.)", () => {
    const pages: ParsedPage[] = [{ page: 1, content: "12" }];
    expect(chunkPages(pages, opts)).toEqual([]);
  });

  it("assigns a strictly increasing global chunkIndex across pages", () => {
    const pages: ParsedPage[] = [
      { page: 1, content: "first page content that is long enough to split into chunks here" },
      { page: 2, content: "second page content that is long enough to split into chunks here" },
    ];
    const chunks = chunkPages(pages, opts);
    const indices = chunks.map((c) => c.chunkIndex);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(new Set(indices).size).toBe(indices.length);
  });

  it("keeps every chunk within a bounded size even with no separators to split on", () => {
    const pages: ParsedPage[] = [{ page: 1, content: "x".repeat(500) }];
    const chunks = chunkPages(pages, opts);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(opts.size * 2);
    }
  });
});
