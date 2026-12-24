import "server-only";

import { ApifyClient } from "apify-client";

import type { RedditPostItem } from "@/types/reddit-scan";
import {
  RedditProviderError,
  type DurableRedditActorRun,
  type DurableRedditDatasetPage,
  type DurableRedditScanProvider,
  type DurableRedditScanRequest,
  type RedditPostSearchProvider,
  type RedditPostSearchRequest,
} from "@/lib/reddit/providers/reddit-post-search-provider";

const HARSH_MAUR_ACTOR_ID = "harshmaur/reddit-scraper";
export const HARSH_MAUR_ACTOR_BUILD = "latest";
export const HARSH_MAUR_DATASET_PAGE_SIZE = 1000;
const DATASET_PAGE_SIZE = HARSH_MAUR_DATASET_PAGE_SIZE;
const MAX_APIFY_START_ATTEMPTS = 3;
const APIFY_START_RETRY_DELAY_MS = 1_000;
const PROVIDER_SCAN_WINDOW_DAYS = 7;
const PROVIDER_SCAN_WINDOW_MS = PROVIDER_SCAN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const TERMINAL_ACTOR_STATUSES = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

type HarshMaurActorInput = {
  searchTerms: string[];
  withinCommunity: string;
  searchPosts: true;
  searchComments: false;
  searchCommunities: false;
  crawlCommentsPerPost: false;
  searchTime: "week";
  searchSort: "new";
  includeNSFW: false;
  aiAnalysis: false;
  maxPostsCount: number;
  postedAfter: string;
  postedBefore: string;
};

export type HarshMaurDurableActorInput = {
  searchTerms: string[];
  searchPosts: true;
  searchComments: false;
  searchCommunities: false;
  crawlCommentsPerPost: false;
  searchTime: "week" | "day";
  searchSort: "relevance" | "new";
  includeNSFW: false;
  aiAnalysis: false;
};

export type HarshMaurDurableRunOptions = {
  build: typeof HARSH_MAUR_ACTOR_BUILD;
  maxTotalChargeUsd: number;
  log: null;
};

export function buildHarshMaurActorInput(request: RedditPostSearchRequest): HarshMaurActorInput {
  const subreddit = request.subreddit.trim().replace(/^r\//i, "");
  const nowMs = Date.now();

  return {
    searchTerms: request.searchTerms,
    withinCommunity: `r/${subreddit}`,
    searchPosts: true,
    searchComments: false,
    searchCommunities: false,
    crawlCommentsPerPost: false,
    // Harmless leftover. postedAfter/postedBefore are the active 7-day
    // restriction; the Actor ignores searchTime when those bounds are set.
    searchTime: "week",
    searchSort: "new",
    includeNSFW: false,
    aiAnalysis: false,
    // Pass postsPerQuery through unchanged. Do not multiply by term count:
    // README documents maxPostsCount as per-term for searchTerms, and a
    // live run with maxPostsCount = postsPerQuery * T stored more than that
    // integer, so it is not a reliable global cap. T and S are controlled
    // before the Actor call, not by inventing a global-limit field.
    maxPostsCount: request.postsPerQuery,
    postedAfter: new Date(nowMs - PROVIDER_SCAN_WINDOW_MS).toISOString(),
    postedBefore: new Date(nowMs).toISOString(),
  };
}

/**
 * Actor input for one durable global scan attempt. Date bounds,
 * `withinCommunity`, and `maxPostsCount` are omitted so `searchTime` and
 * `searchSort` stay active and the Actor default per-term volume applies.
 */
export function buildHarshMaurDurableActorInput(
  request: DurableRedditScanRequest,
): HarshMaurDurableActorInput {
  return {
    searchTerms: request.searchTerms,
    searchPosts: true,
    searchComments: false,
    searchCommunities: false,
    crawlCommentsPerPost: false,
    searchTime: request.searchTime,
    searchSort: request.searchSort,
    includeNSFW: false,
    aiAnalysis: false,
  };
}

export function buildHarshMaurDurableRunOptions(
  request: DurableRedditScanRequest,
): HarshMaurDurableRunOptions {
  return {
    build: HARSH_MAUR_ACTOR_BUILD,
    maxTotalChargeUsd: request.maxTotalChargeUsd,
    log: null,
  };
}

export function mapHarshMaurDatasetItem(item: unknown): RedditPostItem | null {
  if (!isRecord(item) || item.dataType !== "post") {
    return null;
  }

  const id = typeof item.id === "string" ? item.id : "";
  if (!id) {
    return null;
  }

  return {
    id,
    type: "post",
    subreddit: readSubreddit(item),
    title: typeof item.title === "string" ? item.title : "",
    body: typeof item.body === "string" ? item.body : "",
    author: typeof item.authorName === "string" ? item.authorName : "",
    authorId: typeof item.authorId === "string" ? item.authorId : null,
    url: typeof item.contentUrl === "string" ? item.contentUrl : "",
    permalink: typeof item.postUrl === "string" ? item.postUrl : "",
    score: typeof item.score === "number" ? item.score : 0,
    numComments: typeof item.commentsCount === "number" ? item.commentsCount : 0,
    createdAt: toIsoCreatedAt(item.createdAt),
  };
}

export class HarshMaurRedditScraper
  implements RedditPostSearchProvider, DurableRedditScanProvider
{
  async searchPosts(request: RedditPostSearchRequest): Promise<RedditPostItem[]> {
    const token = process.env.APIFY_TOKEN;
    if (!token) {
      throw new RedditProviderError("The Reddit scan provider is not configured.", {
        code: "missing_credentials",
        fatal: true,
      });
    }

    const client = new ApifyClient({ token });
    const input = buildHarshMaurActorInput(request);
    const run = await callActorWithRetry(client, input);

    if (run.status !== "SUCCEEDED") {
      throw new RedditProviderError("The Reddit scan provider run did not succeed.", {
        code: "actor_failed",
        fatal: false,
      });
    }

    if (!run.defaultDatasetId) {
      throw new RedditProviderError("The Reddit scan provider run did not succeed.", {
        code: "actor_failed",
        fatal: false,
      });
    }

    const posts: RedditPostItem[] = [];
    for await (const item of client.dataset(run.defaultDatasetId).listItems({ chunkSize: DATASET_PAGE_SIZE })) {
      const mapped = mapHarshMaurDatasetItem(item);
      if (mapped) {
        posts.push(mapped);
      }
    }

    return posts;
  }

  /**
   * Starts one paid Actor run and returns immediately so the worker can
   * persist the Run ID before waiting. Does not retry: a start whose Run ID
   * was not saved must be investigated, not launched again.
   */
  async startRun(request: DurableRedditScanRequest): Promise<DurableRedditActorRun> {
    const client = createApifyClient();
    const input = buildHarshMaurDurableActorInput(request);
    const options = buildHarshMaurDurableRunOptions(request);

    try {
      const run = await client.actor(HARSH_MAUR_ACTOR_ID).start(input, options);
      return toDurableActorRun(run);
    } catch (error) {
      if (error instanceof RedditProviderError) {
        throw error;
      }
      throw new RedditProviderError("The Reddit scan provider request failed.", {
        code: "apify_request",
        fatal: false,
        cause: error,
      });
    }
  }

  async getRun(
    runId: string,
    options?: { waitForFinishSecs?: number },
  ): Promise<DurableRedditActorRun> {
    const client = createApifyClient();
    const waitForFinish = options?.waitForFinishSecs;

    try {
      const run = await client.run(runId).get(
        waitForFinish && waitForFinish > 0 ? { waitForFinish } : undefined,
      );
      if (!run) {
        throw new RedditProviderError("The Reddit scan provider run could not be loaded.", {
          code: "apify_request",
          fatal: false,
        });
      }
      return toDurableActorRun(run);
    } catch (error) {
      if (error instanceof RedditProviderError) {
        throw error;
      }
      throw new RedditProviderError("The Reddit scan provider request failed.", {
        code: "apify_request",
        fatal: false,
        cause: error,
      });
    }
  }

  async listDatasetPage(
    datasetId: string,
    offset: number,
    limit: number = DATASET_PAGE_SIZE,
  ): Promise<DurableRedditDatasetPage> {
    const client = createApifyClient();

    try {
      const page = await client.dataset(datasetId).listItems({
        offset,
        limit,
      });
      return {
        items: page.items,
        offset: page.offset,
        count: page.count,
        total: page.total,
      };
    } catch (error) {
      throw new RedditProviderError("The Reddit scan provider request failed.", {
        code: "apify_request",
        fatal: false,
        cause: error,
      });
    }
  }
}

export function isTerminalActorStatus(status: string | null | undefined): boolean {
  return status != null && TERMINAL_ACTOR_STATUSES.has(status);
}

export function isSuccessfulDatasetActorStatus(status: string | null | undefined): boolean {
  return status === "SUCCEEDED" || status === "ABORTED";
}

export function isFailedActorAttemptStatus(status: string | null | undefined): boolean {
  return status === "FAILED" || status === "TIMED-OUT";
}

function createApifyClient(): ApifyClient {
  const token = process.env.APIFY_TOKEN;
  if (!token) {
    throw new RedditProviderError("The Reddit scan provider is not configured.", {
      code: "missing_credentials",
      fatal: true,
    });
  }
  return new ApifyClient({ token });
}

function toDurableActorRun(run: {
  id?: string;
  defaultDatasetId?: string;
  status?: string;
}): DurableRedditActorRun {
  const runId = typeof run.id === "string" ? run.id.trim() : "";
  if (!runId) {
    throw new RedditProviderError("The Reddit scan provider run did not return a Run ID.", {
      code: "actor_failed",
      fatal: false,
    });
  }

  const datasetId =
    typeof run.defaultDatasetId === "string" && run.defaultDatasetId.trim() !== ""
      ? run.defaultDatasetId
      : null;

  return {
    runId,
    datasetId,
    status: typeof run.status === "string" ? run.status : "",
  };
}

async function callActorWithRetry(
  client: ApifyClient,
  input: HarshMaurActorInput,
): Promise<{ status?: string; defaultDatasetId?: string }> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_APIFY_START_ATTEMPTS; attempt++) {
    try {
      return await client.actor(HARSH_MAUR_ACTOR_ID).call(input, { log: null });
    } catch (error) {
      lastError = error;
      if (attempt === MAX_APIFY_START_ATTEMPTS) {
        break;
      }
      await sleep(APIFY_START_RETRY_DELAY_MS * attempt);
    }
  }

  throw new RedditProviderError("The Reddit scan provider request failed.", {
    code: "apify_request",
    fatal: false,
    cause: lastError,
  });
}

function readSubreddit(item: Record<string, unknown>): string {
  if (typeof item.parsedCommunityName === "string" && item.parsedCommunityName) {
    return item.parsedCommunityName;
  }
  if (typeof item.communityName === "string" && item.communityName) {
    return item.communityName.replace(/^r\//i, "");
  }
  return "";
}

function toIsoCreatedAt(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
