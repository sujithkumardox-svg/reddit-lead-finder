import { describe, expect, it } from "vitest";

import { scrapedRedditPostIdsFromMapperId } from "@/lib/scans/scraped-reddit-post-ids";

describe("scrapedRedditPostIdsFromMapperId", () => {
  it("copies the mapper post.id into both identifier columns", () => {
    expect(scrapedRedditPostIdsFromMapperId("t3_abc123")).toEqual({
      redditItemId: "t3_abc123",
      redditPostId: "t3_abc123",
    });
  });

  it("does not accept a blank mapper id", () => {
    expect(() => scrapedRedditPostIdsFromMapperId("  ")).toThrow(/usable mapper post.id/);
  });
});
