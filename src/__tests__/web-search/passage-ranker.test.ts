import { describe, expect, it } from "vitest";
import { hasMatchingSearchPassage, rankSearchPassages } from "../../modules/web-search/passage-ranker";

describe("rankSearchPassages", () => {
  it("selects the query-relevant heading-aware passage with offsets", () => {
    const content = [
      "# Introduction",
      "",
      "This long introduction discusses unrelated background material and general history.",
      "",
      "## Retry behavior",
      "",
      "The SDK retries rate limited requests with exponential backoff and respects Retry-After headers.",
    ].join("\n");
    const passages = rankSearchPassages("source-1", content, "SDK retry rate limit", 1);
    expect(passages[0]?.heading).toBe("Retry behavior");
    expect(passages[0]?.text).toContain("Retry-After");
    expect(passages[0]?.startOffset).toBeGreaterThan(0);
  });

  it("ignores stopwords and retains short factual lines matching the query", () => {
    const content = [
      "What is the history of the project and what are the details.",
      "",
      "Released: v4.2.1 on 2026-10-15.",
    ].join("\n");
    const passages = rankSearchPassages("source-2", content, "what is v4.2.1 release", 1);
    expect(passages[0]?.text).toContain("v4.2.1");
  });
});

describe("hasMatchingSearchPassage", () => {
  it("requires one substantive passage instead of a contents list or scattered terms", () => {
    const query = "reset AtlasDB password";
    expect(hasMatchingSearchPassage(
      "## Table of contents\n1. How to reset the AtlasDB password from the account administration console",
      query,
    )).toBe(false);
    expect(hasMatchingSearchPassage(
      "This AtlasDB configuration guide has advice about restoring your system.\n\nThe reset procedure is located in the password settings pane of the account console.",
      query,
    )).toBe(false);
    expect(hasMatchingSearchPassage(
      "To reset the AtlasDB password, open the admin console and choose Reset in the Security panel.",
      query,
    )).toBe(true);
  });
});
