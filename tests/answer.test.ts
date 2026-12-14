import { describe, it, expect } from "vitest";
import { generateAnswer } from "@/lib/generation/answer";

describe("generateAnswer", () => {
  it("short-circuits with no Claude call when nothing was retrieved", async () => {
    // No ANTHROPIC_API_KEY is set in this test environment — if this path
    // reached getAnthropic()/the API call, it would throw. It doesn't.
    const result = await generateAnswer("What is the revenue?", []);
    expect(result).toEqual({
      answer: "I could not find the answer to that in the uploaded documents.",
      citations: [],
      retrieved: [],
      answered: false,
    });
  });
});
