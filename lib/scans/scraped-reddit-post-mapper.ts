import { mapHarshMaurDatasetItem } from "@/lib/reddit/providers/harsh-maur-reddit-scraper";
import { evaluateScrapedRedditPostHold } from "@/lib/scans/scraped-reddit-post-hold";
import type { ScanJobRow } from "@/types/scan-jobs";
import type { ScrapedRedditPostHoldReason } from "@/types/scraped-reddit-posts";

export type ScrapedRedditPostWrite = {
  projectId: string;
  userId: string;
  redditItemId: string;
  redditPostId: string;
  itemType: "post";
  parentPostId: null;
  subreddit: string;
  title: string;
  body: string;
  author: string;
  authorId: string | null;
  url: string;
  permalink: string;
  score: number | null;
  numComments: number | null;
  itemCreatedAt: string | null;
  processingHoldReason: ScrapedRedditPostHoldReason | null;
  firstScanJobId: string;
  lastScanJobId: string;
};

export class ScrapedRedditPostMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScrapedRedditPostMappingError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function rawCreatedAt(value: unknown): unknown {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return value;
}

/**
 * Maps one Actor dataset item onto a durable raw-post row. Non-post items
 * are skipped. A post without a usable mapper id is a persistence error.
 * Missing score, comment count, or creation time is held, never invented.
 */
export function mapDatasetItemToScrapedRedditPost(
  item: unknown,
  job: Pick<ScanJobRow, "id" | "projectId" | "userId">,
): ScrapedRedditPostWrite | null {
  if (!isRecord(item) || item.dataType !== "post") {
    return null;
  }

  const mapped = mapHarshMaurDatasetItem(item);
  if (!mapped) {
    throw new ScrapedRedditPostMappingError(
      "A retrieved Reddit post is missing a usable mapper post.id.",
    );
  }

  const hold = evaluateScrapedRedditPostHold({
    mapperPostId: mapped.id,
    parsedId: item.parsedId,
    score: item.score,
    numComments: item.commentsCount,
    createdAt: rawCreatedAt(item.createdAt),
  });

  return {
    projectId: job.projectId,
    userId: job.userId,
    redditItemId: hold.redditItemId,
    redditPostId: hold.redditPostId,
    itemType: "post",
    parentPostId: null,
    subreddit: mapped.subreddit,
    title: mapped.title,
    body: mapped.body,
    author: mapped.author,
    authorId: mapped.authorId,
    url: mapped.url,
    permalink: mapped.permalink,
    score: hold.score,
    numComments: hold.numComments,
    itemCreatedAt: hold.itemCreatedAt,
    processingHoldReason: hold.processingHoldReason,
    firstScanJobId: job.id,
    lastScanJobId: job.id,
  };
}
