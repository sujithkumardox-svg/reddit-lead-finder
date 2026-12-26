import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ScrapedRedditPostWrite } from "@/lib/scans/scraped-reddit-post-mapper";
import type { ScrapedRedditPostRow } from "@/types/scraped-reddit-posts";
import type { RedditPostItem } from "@/types/reddit-scan";

/**
 * Data access for `public.scraped_reddit_posts`. Writes always use the
 * claimed job's `project_id` and `user_id`. Duplicate Reddit ids for the
 * same project update last-seen metadata instead of inserting a second row.
 */

export class ScrapedRedditPostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScrapedRedditPostError";
  }
}

export type PersistScrapedRedditPostsResult = {
  insertedCount: number;
  duplicateCount: number;
  heldCount: number;
};

type ExistingPostRow = {
  reddit_item_id: string;
};

function throwDatabaseError(scope: string, error: { message: string; code?: string }): never {
  console.error(scope, {
    message: error.message,
    code: error.code,
  });
  throw new ScrapedRedditPostError("Failed to persist scraped Reddit posts.");
}

function toInsertRow(post: ScrapedRedditPostWrite, seenAt: string): Record<string, unknown> {
  return {
    project_id: post.projectId,
    user_id: post.userId,
    reddit_item_id: post.redditItemId,
    reddit_post_id: post.redditPostId,
    item_type: "post",
    parent_post_id: null,
    subreddit: post.subreddit,
    title: post.title,
    body: post.body,
    author: post.author,
    author_id: post.authorId,
    url: post.url,
    permalink: post.permalink,
    score: post.score,
    num_comments: post.numComments,
    item_created_at: post.itemCreatedAt,
    processing_hold_reason: post.processingHoldReason,
    first_scan_job_id: post.firstScanJobId,
    last_scan_job_id: post.lastScanJobId,
    first_seen_at: seenAt,
    last_seen_at: seenAt,
  };
}

export async function persistScrapedRedditPosts(
  client: SupabaseClient,
  input: {
    projectId: string;
    userId: string;
    posts: ScrapedRedditPostWrite[];
    seenAt?: string;
  },
  attempt = 1,
): Promise<PersistScrapedRedditPostsResult> {
  if (input.posts.length === 0) {
    return { insertedCount: 0, duplicateCount: 0, heldCount: 0 };
  }

  for (const post of input.posts) {
    if (post.projectId !== input.projectId || post.userId !== input.userId) {
      throw new ScrapedRedditPostError(
        "Scraped Reddit posts must use the claimed job project and user.",
      );
    }
  }

  const seenAt = input.seenAt ?? new Date().toISOString();
  const ids = input.posts.map((post) => post.redditItemId);
  const { data, error } = await client
    .from("scraped_reddit_posts")
    .select("reddit_item_id")
    .eq("project_id", input.projectId)
    .in("reddit_item_id", ids);

  if (error) {
    throwDatabaseError("persistScrapedRedditPosts lookup error:", error);
  }

  const existingIds = new Set(
    ((data ?? []) as ExistingPostRow[]).map((row) => row.reddit_item_id),
  );
  const newPosts: ScrapedRedditPostWrite[] = [];
  const duplicatePosts: ScrapedRedditPostWrite[] = [];
  const seenInBatch = new Set<string>();

  for (const post of input.posts) {
    if (seenInBatch.has(post.redditItemId)) {
      duplicatePosts.push(post);
      continue;
    }
    seenInBatch.add(post.redditItemId);
    if (existingIds.has(post.redditItemId)) {
      duplicatePosts.push(post);
    } else {
      newPosts.push(post);
    }
  }

  if (newPosts.length > 0) {
    const { error: insertError } = await client
      .from("scraped_reddit_posts")
      .insert(newPosts.map((post) => toInsertRow(post, seenAt)));

    if (insertError) {
      if (insertError.code === "23505" && attempt < 2) {
        return persistScrapedRedditPosts(client, input, attempt + 1);
      }
      throwDatabaseError("persistScrapedRedditPosts insert error:", insertError);
    }
  }

  for (const post of duplicatePosts) {
    const { error: updateError } = await client
      .from("scraped_reddit_posts")
      .update({
        last_scan_job_id: post.lastScanJobId,
        last_seen_at: seenAt,
        subreddit: post.subreddit,
        title: post.title,
        body: post.body,
        author: post.author,
        author_id: post.authorId,
        url: post.url,
        permalink: post.permalink,
        score: post.score,
        num_comments: post.numComments,
        item_created_at: post.itemCreatedAt,
        processing_hold_reason: post.processingHoldReason,
      })
      .eq("project_id", input.projectId)
      .eq("user_id", input.userId)
      .eq("reddit_item_id", post.redditItemId);

    if (updateError) {
      throwDatabaseError("persistScrapedRedditPosts update error:", updateError);
    }
  }

  return {
    insertedCount: newPosts.length,
    duplicateCount: duplicatePosts.length,
    heldCount: input.posts.filter((post) => post.processingHoldReason != null).length,
  };
}

const SCRAPED_POST_COLUMNS =
  "id, project_id, user_id, reddit_item_id, reddit_post_id, item_type, parent_post_id, subreddit, title, body, author, author_id, url, permalink, score, num_comments, item_created_at, processing_hold_reason, first_scan_job_id, last_scan_job_id, first_seen_at, last_seen_at, created_at, updated_at";

function mapScrapedRow(row: Record<string, unknown>): ScrapedRedditPostRow {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    userId: row.user_id as string,
    redditItemId: row.reddit_item_id as string,
    redditPostId: row.reddit_post_id as string,
    itemType: "post",
    parentPostId: null,
    subreddit: row.subreddit as string,
    title: row.title as string,
    body: row.body as string,
    author: row.author as string,
    authorId: (row.author_id as string | null) ?? null,
    url: row.url as string,
    permalink: row.permalink as string,
    score: (row.score as number | null) ?? null,
    numComments: (row.num_comments as number | null) ?? null,
    itemCreatedAt: (row.item_created_at as string | null) ?? null,
    processingHoldReason: (row.processing_hold_reason as string | null) ?? null,
    firstScanJobId: (row.first_scan_job_id as string | null) ?? null,
    lastScanJobId: (row.last_scan_job_id as string | null) ?? null,
    firstSeenAt: row.first_seen_at as string,
    lastSeenAt: row.last_seen_at as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function hasValidCreatedAt(value: string | null): value is string {
  return value != null && value.trim() !== "" && !Number.isNaN(Date.parse(value));
}

export function isEligibleForPhase7(post: ScrapedRedditPostRow): boolean {
  return post.processingHoldReason == null && hasValidCreatedAt(post.itemCreatedAt);
}

export function mapScrapedRedditPostToRedditPostItem(
  post: ScrapedRedditPostRow,
): RedditPostItem {
  if (!isEligibleForPhase7(post) || post.itemCreatedAt == null) {
    throw new ScrapedRedditPostError(
      "A held scraped Reddit post cannot enter Phase 7.",
    );
  }

  return {
    id: post.redditItemId,
    type: "post",
    subreddit: post.subreddit,
    title: post.title,
    body: post.body,
    author: post.author,
    authorId: post.authorId,
    url: post.url,
    permalink: post.permalink,
    // Phase 7 classifies from post text. Null score/comment values stay
    // nullable in storage; the existing RedditPostItem contract uses the
    // observed number when present.
    score: post.score ?? 0,
    numComments: post.numComments ?? 0,
    createdAt: post.itemCreatedAt,
  };
}

export async function listScrapedRedditPostsForProject(
  client: SupabaseClient,
  input: {
    projectId: string;
    userId: string;
  },
): Promise<ScrapedRedditPostRow[]> {
  const { data, error } = await client
    .from("scraped_reddit_posts")
    .select(SCRAPED_POST_COLUMNS)
    .eq("project_id", input.projectId)
    .eq("user_id", input.userId)
    .order("first_seen_at", { ascending: true });

  if (error) {
    throwDatabaseError("listScrapedRedditPostsForProject Supabase error:", error);
  }

  return ((data ?? []) as Record<string, unknown>[]).map(mapScrapedRow);
}

export const ELIGIBLE_SCRAPED_POST_PAGE_SIZE = 100;

export type EligibleScrapedRedditPostCursor = {
  firstSeenAt: string;
  id: string;
};

export type ListEligibleScrapedRedditPostsInput = {
  projectId?: string;
  userId?: string;
  cursor?: EligibleScrapedRedditPostCursor | null;
  pageSize?: number;
};

export type EligibleScrapedRedditPostPage = {
  posts: ScrapedRedditPostRow[];
  nextCursor: EligibleScrapedRedditPostCursor | null;
};

function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function eligiblePostCursorFilter(cursor: EligibleScrapedRedditPostCursor): string {
  const firstSeenAt = quotePostgrestValue(cursor.firstSeenAt);
  const id = quotePostgrestValue(cursor.id);
  return `first_seen_at.gt.${firstSeenAt},and(first_seen_at.eq.${firstSeenAt},id.gt.${id})`;
}

function pageSizeOf(input?: ListEligibleScrapedRedditPostsInput): number {
  const pageSize = input?.pageSize ?? ELIGIBLE_SCRAPED_POST_PAGE_SIZE;
  return Math.max(1, pageSize);
}

/**
 * Reads one stable page of Phase 7-eligible raw posts. Ordering is
 * `(first_seen_at, id)` so a later page can resume after the last seen
 * row without skipping or repeating records.
 */
export async function listEligibleScrapedRedditPostsPage(
  client: SupabaseClient,
  input?: ListEligibleScrapedRedditPostsInput,
): Promise<EligibleScrapedRedditPostPage> {
  const pageSize = pageSizeOf(input);
  let query = client
    .from("scraped_reddit_posts")
    .select(SCRAPED_POST_COLUMNS)
    .is("processing_hold_reason", null)
    .not("item_created_at", "is", null)
    .order("first_seen_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(pageSize);

  if (input?.projectId) {
    query = query.eq("project_id", input.projectId);
  }
  if (input?.userId) {
    query = query.eq("user_id", input.userId);
  }
  if (input?.cursor) {
    query = query.or(eligiblePostCursorFilter(input.cursor));
  }

  const { data, error } = await query;
  if (error) {
    throwDatabaseError("listEligibleScrapedRedditPostsPage Supabase error:", error);
  }

  const rows = ((data ?? []) as Record<string, unknown>[]).map(mapScrapedRow);
  const lastRow = rows[rows.length - 1];
  return {
    posts: rows.filter(isEligibleForPhase7),
    nextCursor:
      rows.length === pageSize && lastRow
        ? { firstSeenAt: lastRow.firstSeenAt, id: lastRow.id }
        : null,
  };
}

/**
 * Loads every Phase 7-eligible raw post by walking stable cursor pages.
 * Callers that previously relied on an unbounded select now receive the
 * complete set instead of a silently truncated first page.
 */
export async function listEligibleScrapedRedditPosts(
  client: SupabaseClient,
  input?: {
    projectId?: string;
    userId?: string;
  },
): Promise<ScrapedRedditPostRow[]> {
  const posts: ScrapedRedditPostRow[] = [];
  const seenIds = new Set<string>();
  let cursor: EligibleScrapedRedditPostCursor | null = null;

  while (true) {
    const page = await listEligibleScrapedRedditPostsPage(client, {
      projectId: input?.projectId,
      userId: input?.userId,
      cursor,
      pageSize: ELIGIBLE_SCRAPED_POST_PAGE_SIZE,
    });

    for (const post of page.posts) {
      if (seenIds.has(post.id)) {
        throw new ScrapedRedditPostError(
          "Eligible scraped Reddit post pagination returned a duplicate row.",
        );
      }
      seenIds.add(post.id);
      posts.push(post);
    }

    if (!page.nextCursor) {
      return posts;
    }
    if (
      cursor &&
      cursor.firstSeenAt === page.nextCursor.firstSeenAt &&
      cursor.id === page.nextCursor.id
    ) {
      throw new ScrapedRedditPostError(
        "Eligible scraped Reddit post pagination did not advance.",
      );
    }
    cursor = page.nextCursor;
  }
}
