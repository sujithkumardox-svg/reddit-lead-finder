import { describe, expect, it } from "vitest";

import { evaluateScrapedRedditPostHold } from "@/lib/scans/scraped-reddit-post-hold";

const completePost = {
  mapperPostId: "t3_abc123",
  parsedId: "abc123",
  score: 12,
  numComments: 4,
  createdAt: "2026-12-22T10:00:00.000Z",
};

describe("evaluateScrapedRedditPostHold", () => {
  it("copies mapper post.id into both identifier columns and ignores parsedId", () => {
    const decision = evaluateScrapedRedditPostHold(completePost);
    expect(decision.redditItemId).toBe("t3_abc123");
    expect(decision.redditPostId).toBe("t3_abc123");
    expect(decision.processingHoldReason).toBeNull();
  });

  it("rejects a missing or blank mapper id", () => {
    expect(() =>
      evaluateScrapedRedditPostHold({ ...completePost, mapperPostId: "  " }),
    ).toThrow(/usable mapper post.id/);
    expect(() =>
      evaluateScrapedRedditPostHold({ ...completePost, mapperPostId: null }),
    ).toThrow(/usable mapper post.id/);
  });

  it("keeps negative Reddit scores valid", () => {
    const decision = evaluateScrapedRedditPostHold({ ...completePost, score: -3 });
    expect(decision.score).toBe(-3);
    expect(decision.processingHoldReason).toBeNull();
  });

  it("holds a post when score or comment count is missing instead of writing zero", () => {
    const missingScore = evaluateScrapedRedditPostHold({ ...completePost, score: null });
    expect(missingScore.score).toBeNull();
    expect(missingScore.processingHoldReason).toBe("missing_score");

    const missingComments = evaluateScrapedRedditPostHold({
      ...completePost,
      numComments: undefined,
    });
    expect(missingComments.numComments).toBeNull();
    expect(missingComments.processingHoldReason).toBe("missing_num_comments");
  });

  it("holds a post when creation time is missing or unparseable and does not invent a timestamp", () => {
    const missing = evaluateScrapedRedditPostHold({ ...completePost, createdAt: "" });
    expect(missing.itemCreatedAt).toBeNull();
    expect(missing.processingHoldReason).toBe("missing_created_at");

    const invalid = evaluateScrapedRedditPostHold({
      ...completePost,
      createdAt: "not-a-timestamp",
    });
    expect(invalid.itemCreatedAt).toBeNull();
    expect(invalid.processingHoldReason).toBe("missing_created_at");
  });
});
