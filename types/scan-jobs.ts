/**
 * Shapes for `public.scan_jobs` - the durable Reddit scan execution table.
 * Customer-facing scan history remains on `sync_logs`.
 */

export type ScanJobKind = "initial" | "daily";

export type ScanJobStatus =
  | "accepted"
  | "leased"
  | "actor_running"
  | "retrieving"
  | "persisting"
  | "processing"
  | "succeeded"
  | "failed"
  | "needs_investigation";

export type ScanJobSearchTime = "week" | "day";

export type ScanJobSearchSort = "relevance" | "new";

export const SCAN_JOB_UNFINISHED_STATUSES: readonly ScanJobStatus[] = [
  "accepted",
  "leased",
  "actor_running",
  "retrieving",
  "persisting",
  "processing",
  "needs_investigation",
];

export const SCAN_JOB_CLAIMABLE_STATUSES: readonly ScanJobStatus[] = [
  "accepted",
  "leased",
  "actor_running",
  "retrieving",
  "persisting",
  "processing",
];

export const SCAN_JOB_TERMINAL_STATUSES: readonly ScanJobStatus[] = [
  "succeeded",
  "failed",
];

/** One started Actor attempt, stored in `scan_jobs.attempt_history`. */
export type ScanJobAttemptHistoryEntry = {
  attemptNumber: number;
  startedAt: string;
  finishedAt: string | null;
  apifyRunId: string | null;
  apifyDatasetId: string | null;
  actorStatus: string | null;
  outcome: string | null;
};

/** Exact search snapshot persisted on an accepted job. */
export type ScanJobSearchSnapshot = {
  keywordTerms: string[];
  intentTerms: string[];
  painTerms: string[];
  searchTerms: string[];
};

/** A row of `scan_jobs`, in camelCase. */
export type ScanJobRow = {
  id: string;
  projectId: string;
  userId: string;
  syncLogId: string | null;
  scanKind: ScanJobKind;
  status: ScanJobStatus;
  searchTime: ScanJobSearchTime;
  searchSort: ScanJobSearchSort;
  keywordTerms: string[];
  intentTerms: string[];
  painTerms: string[];
  searchTerms: string[];
  maxChargeUsd: number;
  scheduledFor: string | null;
  initiatedAt: string;
  acceptedAt: string;
  actorStartRequestedAt: string | null;
  actorStartedAt: string | null;
  completedAt: string | null;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  attemptHistory: ScanJobAttemptHistoryEntry[];
  apifyRunId: string | null;
  apifyDatasetId: string | null;
  actorStatus: string | null;
  datasetOffset: number;
  datasetItemsSeen: number;
  postsPersisted: number;
  heldPostCount: number;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  lastError: string | null;
  customerMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateScanJobInput = {
  userId: string;
  projectId: string;
  syncLogId?: string | null;
  /** Optional override. When omitted, `REDDIT_SEARCH_SORT` is used, defaulting to `relevance`. */
  searchSort?: ScanJobSearchSort;
  /** Optional override. When omitted, the approved initial/daily env charge is used. */
  maxChargeUsd?: number;
  /** Optional caller-supplied snapshot. When omitted, the owned project's stored terms are snapshotted. */
  snapshot?: ScanJobSearchSnapshot;
};

export type CreateDailyScanJobInput = CreateScanJobInput & {
  scheduledFor: string;
};

export type ClaimScanJobInput = {
  jobId: string;
  leaseOwner: string;
  now?: Date;
  leaseDurationMs?: number;
};

export type ScanJobLeaseRef = {
  jobId: string;
  leaseToken: string;
  now?: Date;
};
