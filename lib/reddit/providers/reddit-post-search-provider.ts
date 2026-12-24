import type { RedditPostItem } from "@/types/reddit-scan";

export type RedditPostSearchRequest = {
  subreddit: string;
  searchTerms: string[];
  postsPerQuery: number;
};

export interface RedditPostSearchProvider {
  searchPosts(request: RedditPostSearchRequest): Promise<RedditPostItem[]>;
}

export type DurableRedditScanTime = "week" | "day";
export type DurableRedditScanSort = "relevance" | "new";

/** One global Actor attempt: all accepted search terms, no community filter. */
export type DurableRedditScanRequest = {
  searchTerms: string[];
  searchTime: DurableRedditScanTime;
  searchSort: DurableRedditScanSort;
  maxTotalChargeUsd: number;
};

export type DurableRedditActorRun = {
  runId: string;
  datasetId: string | null;
  status: string;
};

export type DurableRedditDatasetPage = {
  items: unknown[];
  offset: number;
  count: number;
  total: number;
};

/**
 * Durable scan operations used by the background worker. The existing
 * `searchPosts` contract stays in place for the current scan path.
 */
export interface DurableRedditScanProvider {
  startRun(request: DurableRedditScanRequest): Promise<DurableRedditActorRun>;
  getRun(
    runId: string,
    options?: { waitForFinishSecs?: number },
  ): Promise<DurableRedditActorRun>;
  listDatasetPage(
    datasetId: string,
    offset: number,
    limit?: number,
  ): Promise<DurableRedditDatasetPage>;
}

export type RedditProviderErrorCode = "missing_credentials" | "actor_failed" | "apify_request";

/**
 * Provider-specific failure. Missing credentials fail the whole scan;
 * per-subreddit Actor/request failures are skipped by the scanner.
 * Messages must stay secret-free (no tokens, no raw payloads).
 */
export class RedditProviderError extends Error {
  readonly code: RedditProviderErrorCode;
  readonly fatal: boolean;

  constructor(
    message: string,
    options?: {
      code?: RedditProviderErrorCode;
      fatal?: boolean;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "RedditProviderError";
    this.code = options?.code ?? "apify_request";
    this.fatal = options?.fatal ?? this.code === "missing_credentials";
  }
}
