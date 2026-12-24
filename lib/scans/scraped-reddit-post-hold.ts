import { scrapedRedditPostIdsFromMapperId } from "@/lib/scans/scraped-reddit-post-ids";
import type { ScrapedRedditPostHoldReason } from "@/types/scraped-reddit-posts";

export type ScrapedRedditPostHoldInput = {
  mapperPostId: unknown;
  parsedId?: unknown;
  score: unknown;
  numComments: unknown;
  createdAt: unknown;
};

export type ScrapedRedditPostHoldDecision = {
  redditItemId: string;
  redditPostId: string;
  score: number | null;
  numComments: number | null;
  itemCreatedAt: string | null;
  processingHoldReason: ScrapedRedditPostHoldReason | null;
};

function asObservedInteger(value: unknown): number | null | "invalid" {
  if (value == null || value === "") {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return "invalid";
  }
  return value;
}

function parseCreatedAt(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return new Date(parsed).toISOString();
}

/**
 * Prepares durable raw-post numeric/timestamp fields without inventing
 * values. Missing or invalid data is held. Negative scores remain valid.
 * `parsedId` is ignored even if a caller supplies it.
 */
export function evaluateScrapedRedditPostHold(
  input: ScrapedRedditPostHoldInput,
): ScrapedRedditPostHoldDecision {
  if (typeof input.mapperPostId !== "string") {
    throw new Error("A scraped Reddit post requires a usable mapper post.id.");
  }

  const ids = scrapedRedditPostIdsFromMapperId(input.mapperPostId);
  const scoreValue = asObservedInteger(input.score);
  const commentValue = asObservedInteger(input.numComments);
  const itemCreatedAt = parseCreatedAt(input.createdAt);

  let processingHoldReason: ScrapedRedditPostHoldReason | null = null;
  if (itemCreatedAt == null) {
    processingHoldReason = "missing_created_at";
  } else if (scoreValue === null) {
    processingHoldReason = "missing_score";
  } else if (scoreValue === "invalid") {
    processingHoldReason = "invalid_score";
  } else if (commentValue === null) {
    processingHoldReason = "missing_num_comments";
  } else if (commentValue === "invalid" || commentValue < 0) {
    processingHoldReason = "invalid_num_comments";
  }

  return {
    redditItemId: ids.redditItemId,
    redditPostId: ids.redditPostId,
    score: scoreValue === "invalid" ? null : scoreValue,
    numComments:
      commentValue === "invalid" || (typeof commentValue === "number" && commentValue < 0)
        ? null
        : commentValue,
    itemCreatedAt,
    processingHoldReason,
  };
}
