import { describe, expect, it } from "vitest";

import {
  mapDatasetItemToScrapedRedditPost,
  ScrapedRedditPostMappingError,
} from "@/lib/scans/scraped-reddit-post-mapper";

const job = { id: "job-1", projectId: "project-1", userId: "user-1" };

function actorPost(overrides: Record<string, unknown> = {}) {
  return {
    dataType: "post",
    id: "t3_abc123",
    parsedId: "abc123",
    parsedCommunityName: "SaaS",
    title: "Looking for a lead tool",
    body: "Any recommendations?",
    authorName: "some_user",
    authorId: "t2_someuser",
    contentUrl: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    postUrl: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    score: 12,
    commentsCount: 4,
    createdAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

describe("mapDatasetItemToScrapedRedditPost", () => {
  it("copies mapper post.id into both identifier columns and ignores parsedId", () => {
    const mapped = mapDatasetItemToScrapedRedditPost(actorPost(), job);

    expect(mapped?.redditItemId).toBe("t3_abc123");
    expect(mapped?.redditPostId).toBe("t3_abc123");
    expect(mapped?.processingHoldReason).toBeNull();
    expect(mapped?.projectId).toBe("project-1");
  });

  it("skips comments and keeps a missing score null without holding the post", () => {
    expect(mapDatasetItemToScrapedRedditPost({ dataType: "comment", id: "t1_a" }, job)).toBeNull();

    const mapped = mapDatasetItemToScrapedRedditPost(actorPost({ score: undefined }), job);
    expect(mapped?.score).toBeNull();
    expect(mapped?.processingHoldReason).toBeNull();
  });

  it("rejects a post that has no usable mapper id", () => {
    expect(() => mapDatasetItemToScrapedRedditPost(actorPost({ id: "" }), job)).toThrow(
      ScrapedRedditPostMappingError,
    );
  });
});
