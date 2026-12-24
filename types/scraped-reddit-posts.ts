/**
 * Shapes for `public.scraped_reddit_posts` - the shared durable raw-post
 * table. Backend/service-role access only. Both identifier columns are
 * copied from the mapper `post.id` value, never from `parsedId`.
 */

export type ScrapedRedditPostHoldReason =
  | "missing_created_at"
  | "missing_score"
  | "missing_num_comments"
  | "invalid_score"
  | "invalid_num_comments";

/** A row of `scraped_reddit_posts`, in camelCase. */
export type ScrapedRedditPostRow = {
  id: string;
  projectId: string;
  userId: string;
  /** Mapper `post.id`. Must equal `redditPostId`. */
  redditItemId: string;
  /** Mapper `post.id`. Must equal `redditItemId`. */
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
  /** Null when the Actor value was missing or invalid. Negative scores are valid. */
  score: number | null;
  /** Null when the Actor value was missing or invalid. Zero is stored only when observed. */
  numComments: number | null;
  /** Null when Reddit creation time was missing or unparseable. Never invented. */
  itemCreatedAt: string | null;
  processingHoldReason: string | null;
  firstScanJobId: string | null;
  lastScanJobId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
};
