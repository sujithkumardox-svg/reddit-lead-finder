import { describe, expect, it } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ScrapedRedditPostWrite } from "@/lib/scans/scraped-reddit-post-mapper";
import {
  isEligibleForPhase7,
  listEligibleScrapedRedditPosts,
  listEligibleScrapedRedditPostsPage,
  mapScrapedRedditPostToRedditPostItem,
  persistScrapedRedditPosts,
} from "@/services/scraped-reddit-posts";
import type { ScrapedRedditPostRow } from "@/types/scraped-reddit-posts";

type Row = Record<string, unknown>;

function post(overrides: Partial<ScrapedRedditPostWrite> = {}): ScrapedRedditPostWrite {
  return {
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc123",
    redditPostId: "t3_abc123",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Looking for a lead tool",
    body: "Any recommendations?",
    author: "some_user",
    authorId: "t2_someuser",
    url: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    permalink: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    score: 12,
    numComments: 4,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    processingHoldReason: null,
    firstScanJobId: "job-1",
    lastScanJobId: "job-1",
    ...overrides,
  };
}

function createMemoryClient(seed: Row[] = []): { client: SupabaseClient; rows: Row[] } {
  const rows = [...seed];

  function from() {
    const filters: Array<(row: Row) => boolean> = [];
    let action: "select" | "insert" | "update" = "select";
    let payload: Row | Row[] | null = null;
    let inIds: string[] | null = null;

    const chain: Record<string, unknown> = {
      select: () => chain,
      insert: (value: Row | Row[]) => {
        action = "insert";
        payload = value;
        return chain;
      },
      update: (value: Row) => {
        action = "update";
        payload = value;
        return chain;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return chain;
      },
      in: (column: string, values: string[]) => {
        inIds = values;
        filters.push((row) => values.includes(String(row[column])));
        return chain;
      },
      then: undefined,
    };

    const execute = async () => {
      if (action === "insert" && payload) {
        const incoming = Array.isArray(payload) ? payload : [payload];
        for (const row of incoming) {
          const duplicate = rows.find(
            (existing) =>
              existing.project_id === row.project_id &&
              existing.reddit_item_id === row.reddit_item_id,
          );
          if (duplicate) {
            return {
              data: null,
              error: { code: "23505", message: "duplicate key" },
            };
          }
          rows.push({ id: `post-${rows.length + 1}`, ...row });
        }
        return { data: incoming, error: null };
      }

      const matched = rows.filter((row) => filters.every((filter) => filter(row)));
      if (action === "update" && payload && !Array.isArray(payload)) {
        for (const row of matched) {
          Object.assign(row, payload);
        }
        return { data: matched, error: null };
      }

      return { data: matched, error: null };
    };

    chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      execute().then(resolve, reject);

    void inIds;
    return chain;
  }

  return {
    client: { from } as unknown as SupabaseClient,
    rows,
  };
}

describe("persistScrapedRedditPosts", () => {
  it("inserts new posts for the claimed project", async () => {
    const memory = createMemoryClient();
    const result = await persistScrapedRedditPosts(memory.client, {
      projectId: "project-1",
      userId: "user-1",
      posts: [post()],
      seenAt: "2026-12-24T06:00:00.000Z",
    });

    expect(result).toEqual({ insertedCount: 1, duplicateCount: 0, heldCount: 0 });
    expect(memory.rows).toHaveLength(1);
    expect(memory.rows[0].reddit_item_id).toBe("t3_abc123");
    expect(memory.rows[0].reddit_post_id).toBe("t3_abc123");
  });

  it("updates last-seen metadata for a duplicate project post instead of inserting again", async () => {
    const memory = createMemoryClient([
      {
        project_id: "project-1",
        user_id: "user-1",
        reddit_item_id: "t3_abc123",
        first_scan_job_id: "job-0",
        last_scan_job_id: "job-0",
        last_seen_at: "2026-12-20T00:00:00.000Z",
      },
    ]);

    const result = await persistScrapedRedditPosts(memory.client, {
      projectId: "project-1",
      userId: "user-1",
      posts: [post({ lastScanJobId: "job-2" })],
      seenAt: "2026-12-24T06:00:00.000Z",
    });

    expect(result.insertedCount).toBe(0);
    expect(result.duplicateCount).toBe(1);
    expect(memory.rows).toHaveLength(1);
    expect(memory.rows[0].first_scan_job_id).toBe("job-0");
    expect(memory.rows[0].last_scan_job_id).toBe("job-2");
    expect(memory.rows[0].last_seen_at).toBe("2026-12-24T06:00:00.000Z");
  });

  it("rejects posts that do not belong to the claimed job", async () => {
    const memory = createMemoryClient();
    await expect(
      persistScrapedRedditPosts(memory.client, {
        projectId: "project-1",
        userId: "user-1",
        posts: [post({ projectId: "project-2" })],
      }),
    ).rejects.toThrow(/claimed job project and user/);
  });
});

function rawRow(overrides: Partial<ScrapedRedditPostRow> = {}): ScrapedRedditPostRow {
  return {
    id: "raw-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc123",
    redditPostId: "t3_abc123",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Looking for a lead tool",
    body: "Any recommendations?",
    author: "some_user",
    authorId: "t2_someuser",
    url: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    permalink: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    score: 12,
    numComments: 4,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    processingHoldReason: null,
    firstScanJobId: "job-1",
    lastScanJobId: "job-1",
    firstSeenAt: "2026-12-24T06:00:00.000Z",
    lastSeenAt: "2026-12-24T06:00:00.000Z",
    createdAt: "2026-12-24T06:00:00.000Z",
    updatedAt: "2026-12-24T06:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 7 eligibility for scraped posts", () => {
  it("maps an eligible raw post onto the existing RedditPostItem shape", () => {
    expect(mapScrapedRedditPostToRedditPostItem(rawRow())).toMatchObject({
      id: "t3_abc123",
      score: 12,
      numComments: 4,
      createdAt: "2026-12-22T10:00:00.000Z",
    });
  });

  it("excludes held posts from Phase 7", () => {
    const held = rawRow({
      itemCreatedAt: null,
      processingHoldReason: "missing_created_at",
    });
    expect(isEligibleForPhase7(held)).toBe(false);
    expect(() => mapScrapedRedditPostToRedditPostItem(held)).toThrow(/cannot enter Phase 7/);
  });

  it("keeps posts with null score or comment count eligible when they are not held", () => {
    const missingScore = rawRow({ score: null, processingHoldReason: null });
    const missingComments = rawRow({ numComments: null, processingHoldReason: null });

    expect(isEligibleForPhase7(missingScore)).toBe(true);
    expect(isEligibleForPhase7(missingComments)).toBe(true);
    expect(mapScrapedRedditPostToRedditPostItem(missingScore).id).toBe("t3_abc123");
    expect(mapScrapedRedditPostToRedditPostItem(missingComments).id).toBe("t3_abc123");
  });
});

function dbRow(overrides: Row = {}): Row {
  return {
    id: "raw-1",
    project_id: "project-1",
    user_id: "user-1",
    reddit_item_id: "t3_abc123",
    reddit_post_id: "t3_abc123",
    item_type: "post",
    parent_post_id: null,
    subreddit: "SaaS",
    title: "Looking for a lead tool",
    body: "Any recommendations?",
    author: "some_user",
    author_id: "t2_someuser",
    url: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    permalink: "https://www.reddit.com/r/SaaS/comments/abc123/looking/",
    score: 12,
    num_comments: 4,
    item_created_at: "2026-12-22T10:00:00.000Z",
    processing_hold_reason: null,
    first_scan_job_id: "job-1",
    last_scan_job_id: "job-1",
    first_seen_at: "2026-12-24T06:00:00.000Z",
    last_seen_at: "2026-12-24T06:00:00.000Z",
    created_at: "2026-12-24T06:00:00.000Z",
    updated_at: "2026-12-24T06:00:00.000Z",
    ...overrides,
  };
}

function createListingClient(seed: Row[] = [], options?: { fail?: boolean }): SupabaseClient {
  const rows = [...seed];

  function from() {
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ column: string; ascending: boolean }> = [];
    let limitCount: number | null = null;
    let cursorFilter: string | null = null;

    const chain: Record<string, unknown> = {
      select: () => chain,
      is: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return chain;
      },
      not: (column: string, operator: string, value: unknown) => {
        if (operator === "is" && value === null) {
          filters.push((row) => row[column] != null);
        }
        return chain;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return chain;
      },
      order: (column: string, orderOptions?: { ascending?: boolean }) => {
        orders.push({ column, ascending: orderOptions?.ascending !== false });
        return chain;
      },
      limit: (count: number) => {
        limitCount = count;
        return chain;
      },
      or: (filter: string) => {
        cursorFilter = filter;
        return chain;
      },
    };

    const execute = async () => {
      if (options?.fail) {
        return { data: null, error: { message: "eligible post page unavailable" } };
      }

      let matched = rows.filter((row) => filters.every((filter) => filter(row)));
      if (cursorFilter) {
        const firstSeenMatch = cursorFilter.match(/first_seen_at\.gt\."([^"]+)"/);
        const idMatch = cursorFilter.match(/id\.gt\."([^"]+)"/);
        const cursorFirstSeenAt = firstSeenMatch?.[1];
        const cursorId = idMatch?.[1];
        matched = matched.filter((row) => {
          const firstSeenAt = String(row.first_seen_at);
          const id = String(row.id);
          return (
            firstSeenAt > String(cursorFirstSeenAt) ||
            (firstSeenAt === cursorFirstSeenAt && id > String(cursorId))
          );
        });
      }

      matched.sort((left, right) => {
        for (const order of orders) {
          const leftValue = String(left[order.column] ?? "");
          const rightValue = String(right[order.column] ?? "");
          if (leftValue === rightValue) {
            continue;
          }
          return order.ascending
            ? leftValue.localeCompare(rightValue)
            : rightValue.localeCompare(leftValue);
        }
        return 0;
      });

      if (limitCount != null) {
        matched = matched.slice(0, limitCount);
      }

      return { data: matched, error: null };
    };

    chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      execute().then(resolve, reject);

    return chain;
  }

  return { from } as unknown as SupabaseClient;
}

function eligibleDbRows(count: number, overrides: Row = {}): Row[] {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return dbRow({
      id: `raw-${n}`,
      reddit_item_id: `t3_${n}`,
      reddit_post_id: `t3_${n}`,
      first_seen_at: `2026-12-24T06:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
      ...overrides,
    });
  });
}

describe("eligible scraped Reddit post pagination", () => {
  it("returns more than 100 eligible posts across stable cursor pages", async () => {
    const client = createListingClient(eligibleDbRows(101));

    const firstPage = await listEligibleScrapedRedditPostsPage(client, { pageSize: 100 });
    expect(firstPage.posts).toHaveLength(100);
    expect(firstPage.nextCursor).toEqual({
      firstSeenAt: firstPage.posts[99]?.firstSeenAt,
      id: "raw-100",
    });

    const secondPage = await listEligibleScrapedRedditPostsPage(client, {
      pageSize: 100,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.posts.map((post) => post.id)).toEqual(["raw-101"]);
    expect(secondPage.nextCursor).toBeNull();

    const all = await listEligibleScrapedRedditPosts(client);
    expect(all).toHaveLength(101);
    expect(new Set(all.map((post) => post.id)).size).toBe(101);
    expect(all[0]?.id).toBe("raw-001");
    expect(all[100]?.id).toBe("raw-101");
  });

  it("does not skip or duplicate rows that share the same first_seen_at", async () => {
    const client = createListingClient([
      dbRow({ id: "raw-b", reddit_item_id: "t3_b", reddit_post_id: "t3_b", first_seen_at: "2026-12-24T06:00:00.000Z" }),
      dbRow({ id: "raw-a", reddit_item_id: "t3_a", reddit_post_id: "t3_a", first_seen_at: "2026-12-24T06:00:00.000Z" }),
      dbRow({ id: "raw-c", reddit_item_id: "t3_c", reddit_post_id: "t3_c", first_seen_at: "2026-12-24T06:00:01.000Z" }),
    ]);

    const firstPage = await listEligibleScrapedRedditPostsPage(client, { pageSize: 2 });
    expect(firstPage.posts.map((post) => post.id)).toEqual(["raw-a", "raw-b"]);

    const secondPage = await listEligibleScrapedRedditPostsPage(client, {
      pageSize: 2,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.posts.map((post) => post.id)).toEqual(["raw-c"]);

    const all = await listEligibleScrapedRedditPosts(client);
    expect(all.map((post) => post.id)).toEqual(["raw-a", "raw-b", "raw-c"]);
  });

  it("keeps project and user isolation while paging", async () => {
    const client = createListingClient([
      dbRow({ id: "raw-p1", project_id: "project-1", user_id: "user-1" }),
      dbRow({
        id: "raw-p2",
        project_id: "project-2",
        user_id: "user-2",
        reddit_item_id: "t3_other",
        reddit_post_id: "t3_other",
      }),
      dbRow({
        id: "raw-wrong-user",
        project_id: "project-1",
        user_id: "user-2",
        reddit_item_id: "t3_wrong",
        reddit_post_id: "t3_wrong",
      }),
    ]);

    const posts = await listEligibleScrapedRedditPosts(client, {
      projectId: "project-1",
      userId: "user-1",
    });

    expect(posts.map((post) => post.id)).toEqual(["raw-p1"]);
  });

  it("preserves hold and eligibility filters while paging", async () => {
    const client = createListingClient([
      dbRow({ id: "raw-eligible" }),
      dbRow({
        id: "raw-held",
        reddit_item_id: "t3_held",
        reddit_post_id: "t3_held",
        processing_hold_reason: "missing_created_at",
        item_created_at: null,
      }),
      dbRow({
        id: "raw-invalid-created",
        reddit_item_id: "t3_invalid",
        reddit_post_id: "t3_invalid",
        item_created_at: "not-a-date",
      }),
    ]);

    const posts = await listEligibleScrapedRedditPosts(client, {
      projectId: "project-1",
      userId: "user-1",
    });

    expect(posts.map((post) => post.id)).toEqual(["raw-eligible"]);
  });

  it("surfaces pagination query failures instead of returning a partial success", async () => {
    const client = createListingClient(eligibleDbRows(2), { fail: true });

    await expect(listEligibleScrapedRedditPostsPage(client)).rejects.toThrow(
      /Failed to persist scraped Reddit posts/,
    );
    await expect(listEligibleScrapedRedditPosts(client)).rejects.toThrow(
      /Failed to persist scraped Reddit posts/,
    );
  });
});
