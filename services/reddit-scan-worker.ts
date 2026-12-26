import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isFailedActorAttemptStatus,
  isSuccessfulDatasetActorStatus,
  isTerminalActorStatus,
} from "@/lib/reddit/providers/harsh-maur-reddit-scraper";
import { RedditProviderError } from "@/lib/reddit/providers/reddit-post-search-provider";
import type { DurableRedditScanProvider } from "@/lib/reddit/providers/reddit-post-search-provider";
import { DEFAULT_SCAN_JOB_LEASE_MS } from "@/lib/scans/scan-job-config";
import {
  canResumeKnownActorRun,
  hasLiveLease,
  isScanJobClaimEligible,
} from "@/lib/scans/scan-job-lease";
import {
  canStartAnotherActorAttempt,
  nextActorAttemptAt,
  scanFailureCustomerMessage,
} from "@/lib/scans/scan-job-retry";
import { validateScanJobSearchSnapshot } from "@/lib/scans/scan-job-snapshot";
import {
  mapDatasetItemToScrapedRedditPost,
  ScrapedRedditPostMappingError,
} from "@/lib/scans/scraped-reddit-post-mapper";
import {
  claimScanJob,
  heartbeatScanJob,
  listClaimableScanJobIds,
  listProcessingScanJobs,
  markScanJobNeedsInvestigation,
  prepareScanJobActorRetry,
  recordActorStartRequested,
  ScanJobError,
  updateScanJobWithLease,
} from "@/services/scan-jobs";
import { completeScanJobIfE2EReady } from "@/services/scan-job-completion";
import {
  handoffScanJobPostsToPhase7,
  recoverPendingScrapedPostHandoffs,
} from "@/services/scraped-reddit-phase7-handoff";
import { persistScrapedRedditPosts } from "@/services/scraped-reddit-posts";
import type { ScanJobAttemptHistoryEntry, ScanJobRow } from "@/types/scan-jobs";

const DATASET_PAGE_SIZE = 1000;
const RUN_POLL_WAIT_SECS = 20;
const HEARTBEAT_EVERY_MS = 30_000;
const RUN_ID_PERSIST_ATTEMPTS = 3;

export type RedditScanWorkerDeps = {
  client: SupabaseClient;
  provider: DurableRedditScanProvider;
  leaseOwner: string;
  leaseDurationMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  handoffEligiblePosts?: (job: ScanJobRow) => Promise<void>;
  recoverPendingHandoffs?: () => Promise<number>;
};

export type ProcessScanJobResult = {
  jobId: string;
  status: ScanJobRow["status"];
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function leaseMs(deps: RedditScanWorkerDeps): number {
  return deps.leaseDurationMs ?? DEFAULT_SCAN_JOB_LEASE_MS;
}

function nowDate(deps: RedditScanWorkerDeps): Date {
  return deps.now?.() ?? new Date();
}

async function heartbeat(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<ScanJobRow> {
  if (!job.leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }
  return heartbeatScanJob(deps.client, {
    jobId: job.id,
    leaseToken: job.leaseToken,
    leaseDurationMs: leaseMs(deps),
  });
}

async function updateJob(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  update: Parameters<typeof updateScanJobWithLease>[1]["update"],
): Promise<ScanJobRow> {
  if (!job.leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }
  return updateScanJobWithLease(deps.client, {
    jobId: job.id,
    leaseToken: job.leaseToken,
    update,
  });
}

function replaceAttemptHistory(
  job: ScanJobRow,
  patch: Partial<ScanJobAttemptHistoryEntry>,
): ScanJobAttemptHistoryEntry[] {
  const history = [...job.attemptHistory];
  const current = history[history.length - 1];
  if (!current || current.attemptNumber !== job.attemptCount) {
    history.push({
      attemptNumber: job.attemptCount,
      startedAt: job.actorStartedAt ?? job.actorStartRequestedAt ?? nowIso(job),
      finishedAt: null,
      apifyRunId: job.apifyRunId,
      apifyDatasetId: job.apifyDatasetId,
      actorStatus: job.actorStatus,
      outcome: null,
      ...patch,
    });
    return history;
  }

  history[history.length - 1] = { ...current, ...patch };
  return history;
}

function nowIso(job: ScanJobRow): string {
  return job.updatedAt || new Date().toISOString();
}

async function persistRunIdentifiers(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  run: { runId: string; datasetId: string | null; status: string },
): Promise<ScanJobRow> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= RUN_ID_PERSIST_ATTEMPTS; attempt++) {
    try {
      return await updateJob(deps, job, {
        status: job.status === "processing" ? "processing" : "actor_running",
        apifyRunId: run.runId,
        apifyDatasetId: run.datasetId,
        actorStatus: run.status || job.actorStatus,
        attemptHistory: replaceAttemptHistory(job, {
          apifyRunId: run.runId,
          apifyDatasetId: run.datasetId,
          actorStatus: run.status || job.actorStatus,
        }),
        lastError: null,
      });
    } catch (error) {
      lastError = error;
      if (error instanceof ScanJobError && error.code === "lease_lost") {
        throw error;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new ScanJobError("Failed to persist the Apify Run ID.", "database");
}

async function investigate(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  lastError: string,
): Promise<ScanJobRow> {
  if (!job.leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }
  return markScanJobNeedsInvestigation(deps.client, {
    jobId: job.id,
    leaseToken: job.leaseToken,
    lastError,
  });
}

function durableRequestFromJob(job: ScanJobRow) {
  const snapshot = validateScanJobSearchSnapshot({
    keywordTerms: job.keywordTerms,
    intentTerms: job.intentTerms,
    painTerms: job.painTerms,
    searchTerms: job.searchTerms,
  });

  if (job.searchTime !== "week" && job.searchTime !== "day") {
    throw new Error("The scan job search window is invalid.");
  }
  if (job.searchSort !== "relevance" && job.searchSort !== "new") {
    throw new Error("The scan job search sort is invalid.");
  }
  if (!Number.isFinite(job.maxChargeUsd) || job.maxChargeUsd <= 0) {
    throw new Error("The scan job charge limit is invalid.");
  }

  return {
    searchTerms: snapshot.searchTerms,
    searchTime: job.searchTime,
    searchSort: job.searchSort,
    maxTotalChargeUsd: job.maxChargeUsd,
  };
}

async function waitForTerminalRun(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  runId: string,
): Promise<{ job: ScanJobRow; status: string; datasetId: string | null }> {
  let current = job;
  let lastHeartbeatAt = 0;

  while (true) {
    if (Date.now() - lastHeartbeatAt >= HEARTBEAT_EVERY_MS) {
      current = await heartbeat(deps, current);
      lastHeartbeatAt = Date.now();
    }

    const run = await deps.provider.getRun(runId, { waitForFinishSecs: RUN_POLL_WAIT_SECS });
    if (run.datasetId && run.datasetId !== current.apifyDatasetId) {
      current = await persistRunIdentifiers(deps, current, run);
    } else if (run.status && run.status !== current.actorStatus) {
      current = await updateJob(deps, current, {
        actorStatus: run.status,
        attemptHistory: replaceAttemptHistory(current, { actorStatus: run.status }),
      });
    }

    if (isTerminalActorStatus(run.status)) {
      current = await persistRunIdentifiers(deps, current, {
        runId,
        datasetId: run.datasetId ?? current.apifyDatasetId,
        status: run.status,
      });
      return {
        job: current,
        status: run.status,
        datasetId: run.datasetId ?? current.apifyDatasetId,
      };
    }
  }
}

async function persistDataset(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  datasetId: string,
): Promise<ScanJobRow> {
  let current = await updateJob(deps, job, {
    status: "retrieving",
    apifyDatasetId: datasetId,
  });

  let offset = current.datasetOffset;
  let itemsSeen = current.datasetItemsSeen;
  let postsPersisted = current.postsPersisted;
  let heldPostCount = current.heldPostCount;

  while (true) {
    current = await heartbeat(deps, current);
    const page = await deps.provider.listDatasetPage(datasetId, offset, DATASET_PAGE_SIZE);
    const writes = [];

    for (const item of page.items) {
      const mapped = mapDatasetItemToScrapedRedditPost(item, current);
      if (mapped) {
        writes.push(mapped);
      }
    }

    current = await updateJob(deps, current, { status: "persisting" });
    const persisted = await persistScrapedRedditPosts(deps.client, {
      projectId: current.projectId,
      userId: current.userId,
      posts: writes,
    });

    offset += page.items.length;
    itemsSeen += page.items.length;
    postsPersisted += persisted.insertedCount;
    heldPostCount += writes.filter((post) => post.processingHoldReason != null).length;

    current = await updateJob(deps, current, {
      status: "retrieving",
      datasetOffset: offset,
      datasetItemsSeen: itemsSeen,
      postsPersisted,
      heldPostCount,
      lastError: null,
    });

    const reachedEnd = page.items.length === 0 || page.items.length < DATASET_PAGE_SIZE;
    if (reachedEnd) {
      if (page.total > 0 && offset < page.total) {
        throw new Error("Dataset retrieval stopped before every available item was read.");
      }
      return current;
    }
  }
}

async function handoffPersistedPosts(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<void> {
  if (deps.handoffEligiblePosts) {
    await deps.handoffEligiblePosts(job);
    return;
  }
  await handoffScanJobPostsToPhase7(deps.client, job);
}

async function markScanJobProcessing(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<ScanJobRow> {
  return updateJob(deps, job, {
    status: "processing",
    lastError: null,
    customerMessage: null,
    attemptHistory: replaceAttemptHistory(job, {
      actorStatus: job.actorStatus,
      apifyRunId: job.apifyRunId,
      apifyDatasetId: job.apifyDatasetId,
    }),
  });
}

async function heartbeatWhileProcessing(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  work: () => Promise<void>,
): Promise<ScanJobRow> {
  let current = await heartbeat(deps, job);
  const sleep = deps.sleep ?? defaultSleep;
  let stopped = false;
  let releaseWait: (() => void) | undefined;
  const stoppedWait = new Promise<void>((resolve) => {
    releaseWait = resolve;
  });

  const ticker = (async () => {
    while (!stopped) {
      await Promise.race([sleep(HEARTBEAT_EVERY_MS), stoppedWait]);
      if (stopped) {
        return;
      }
      current = await heartbeat(deps, current);
    }
  })();

  try {
    await work();
  } finally {
    stopped = true;
    releaseWait?.();
    await ticker;
  }

  return current;
}

async function runDownstreamProcessing(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<ScanJobRow> {
  return heartbeatWhileProcessing(deps, job, async () => {
    await handoffPersistedPosts(deps, job);
  });
}

async function finishProcessingIfReady(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<ScanJobRow> {
  if (!job.leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }
  return completeScanJobIfE2EReady(deps.client, {
    jobId: job.id,
    leaseToken: job.leaseToken,
    now: nowDate(deps),
    leaseDurationMs: leaseMs(deps),
    sleep: deps.sleep,
  });
}

function isTerminalProcessingOutcome(status: ScanJobRow["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "needs_investigation";
}

/**
 * After drain/recovery, complete processing jobs this worker still owns,
 * or reclaim expired processing leases. Never starts a new Apify run.
 */
export async function completeOwnedProcessingScanJobs(
  deps: RedditScanWorkerDeps,
): Promise<number> {
  const jobs = await listProcessingScanJobs(deps.client);
  let completed = 0;

  for (const job of jobs) {
    try {
      if (
        job.leaseOwner === deps.leaseOwner &&
        job.leaseToken &&
        hasLiveLease(job, nowDate(deps))
      ) {
        const finished = await finishProcessingIfReady(deps, job);
        if (isTerminalProcessingOutcome(finished.status)) {
          completed += 1;
        }
        continue;
      }

      if (!isScanJobClaimEligible(job, nowDate(deps))) {
        continue;
      }

      const claimed = await claimScanJob(deps.client, {
        jobId: job.id,
        leaseOwner: deps.leaseOwner,
        leaseDurationMs: leaseMs(deps),
      });
      if (claimed.status !== "processing") {
        continue;
      }
      const result = await processClaimedScanJob(deps, claimed);
      if (isTerminalProcessingOutcome(result.status)) {
        completed += 1;
      }
    } catch (error) {
      if (error instanceof ScanJobError && error.code === "lease_lost") {
        continue;
      }
      if (
        error instanceof ScanJobError &&
        (error.code === "claim_rejected" || error.code === "investigation_required")
      ) {
        continue;
      }
      const message =
        error instanceof Error ? error.message : "Scan completion recovery did not finish.";
      if (job.leaseToken && job.leaseOwner === deps.leaseOwner) {
        try {
          await updateJob(deps, job, { lastError: message });
        } catch {
          // Lease loss is handled by the next claim. Do not start another run.
        }
      }
    }
  }

  return completed;
}

async function failOrRetryAttempt(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
  lastError: string,
): Promise<ScanJobRow> {
  const finishedAt = nowDate(deps).toISOString();
  let current = await updateJob(deps, job, {
    status: "actor_running",
    actorStatus: job.actorStatus,
    lastError,
    attemptHistory: replaceAttemptHistory(job, {
      finishedAt,
      actorStatus: job.actorStatus,
      outcome: "failed",
    }),
  });

  if (
    canStartAnotherActorAttempt(current.attemptCount, current.maxAttempts) &&
    current.leaseToken
  ) {
    current = await prepareScanJobActorRetry(deps.client, {
      jobId: current.id,
      leaseToken: current.leaseToken,
    });
    return updateJob(deps, current, {
      status: "leased",
      datasetOffset: 0,
      datasetItemsSeen: 0,
      nextAttemptAt: nextActorAttemptAt(nowDate(deps), current.scanKind, job.attemptCount),
      lastError,
      customerMessage: null,
    });
  }

  return updateJob(deps, current, {
    status: "failed",
    completedAt: finishedAt,
    lastError,
    customerMessage: current.customerMessage ?? scanFailureCustomerMessage(current.scanKind),
  });
}

async function startNewActorAttempt(
  deps: RedditScanWorkerDeps,
  job: ScanJobRow,
): Promise<ScanJobRow> {
  const request = durableRequestFromJob(job);
  if (!job.leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }

  let current = await recordActorStartRequested(deps.client, {
    jobId: job.id,
    leaseToken: job.leaseToken,
  });

  try {
    const run = await deps.provider.startRun(request);
    current = await persistRunIdentifiers(deps, current, run);
    return current;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "An Actor start was requested but no Run ID was saved.";
    return investigate(
      deps,
      current,
      `An Actor start was requested but no Run ID was saved. ${message}`,
    );
  }
}

/**
 * Claims one job if needed, then runs or resumes its Actor attempt.
 * A saved Run ID is always resumed. A new paid run starts only when no
 * Run ID exists and the start marker has not already been written.
 */
export async function processClaimedScanJob(
  deps: RedditScanWorkerDeps,
  claimed: ScanJobRow,
): Promise<ProcessScanJobResult> {
  let job = claimed;

  try {
    while (true) {
      if (job.status === "processing") {
        if (!canResumeKnownActorRun(job)) {
          job = await investigate(
            deps,
            job,
            "A processing scan job is missing its saved Apify Run ID. The job needs investigation.",
          );
          return { jobId: job.id, status: job.status };
        }

        try {
          job = await runDownstreamProcessing(deps, job);
        } catch (error) {
          if (error instanceof ScanJobError && error.code === "lease_lost") {
            throw error;
          }
          const message =
            error instanceof Error ? error.message : "Phase 7 handoff did not finish.";
          job = await updateJob(deps, job, {
            status: "processing",
            lastError: message,
          });
        }
        job = await finishProcessingIfReady(deps, job);
        return { jobId: job.id, status: job.status };
      }

      if (canResumeKnownActorRun(job)) {
        job = await heartbeat(deps, job);
      } else {
        try {
          durableRequestFromJob(job);
        } catch (error) {
          const message = error instanceof Error ? error.message : "The scan job snapshot is invalid.";
          job = await investigate(deps, job, message);
          return { jobId: job.id, status: job.status };
        }
        if (!canStartAnotherActorAttempt(job.attemptCount, job.maxAttempts)) {
          job = await updateJob(deps, job, {
            status: "failed",
            completedAt: nowDate(deps).toISOString(),
            lastError: "The maximum number of Actor attempts has already been reached.",
            customerMessage:
              job.customerMessage ?? scanFailureCustomerMessage(job.scanKind),
          });
          return { jobId: job.id, status: job.status };
        }
        job = await startNewActorAttempt(deps, job);
        if (job.status === "needs_investigation") {
          return { jobId: job.id, status: job.status };
        }
      }

      if (!job.apifyRunId) {
        job = await investigate(
          deps,
          job,
          "An Actor start was requested but no Run ID was saved. The job needs investigation.",
        );
        return { jobId: job.id, status: job.status };
      }

      const terminal = await waitForTerminalRun(deps, job, job.apifyRunId);
      job = terminal.job;

      if (isSuccessfulDatasetActorStatus(terminal.status)) {
        if (!terminal.datasetId) {
          job = await investigate(
            deps,
            job,
            "The Actor run finished without a dataset ID. The job needs investigation.",
          );
          return { jobId: job.id, status: job.status };
        }

        job = await persistDataset(deps, job, terminal.datasetId);
        job = await markScanJobProcessing(deps, job);
        try {
          job = await runDownstreamProcessing(deps, job);
        } catch (error) {
          if (error instanceof ScanJobError && error.code === "lease_lost") {
            throw error;
          }
          const message =
            error instanceof Error ? error.message : "Phase 7 handoff did not finish.";
          job = await updateJob(deps, job, {
            status: "processing",
            lastError: message,
          });
        }
        job = await finishProcessingIfReady(deps, job);
        return { jobId: job.id, status: job.status };
      }

      if (isFailedActorAttemptStatus(terminal.status)) {
        if (terminal.datasetId) {
          try {
            job = await persistDataset(deps, job, terminal.datasetId);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "Failed to persist the Actor dataset.";
            job = await updateJob(deps, job, { lastError: message });
            return { jobId: job.id, status: job.status };
          }
        }
        job = await failOrRetryAttempt(
          deps,
          job,
          `The Actor run finished with status ${terminal.status}.`,
        );
        if (
          job.status === "leased" &&
          job.apifyRunId == null &&
          Date.parse(job.nextAttemptAt) <= nowDate(deps).getTime()
        ) {
          continue;
        }
        return { jobId: job.id, status: job.status };
      }

      job = await investigate(
        deps,
        job,
        `The Actor run finished with unexpected status ${terminal.status}.`,
      );
      return { jobId: job.id, status: job.status };
    }
  } catch (error) {
    if (error instanceof ScanJobError && error.code === "lease_lost") {
      throw error;
    }
    if (error instanceof ScanJobError && error.code === "investigation_required") {
      return { jobId: job.id, status: "needs_investigation" };
    }

    const message =
      error instanceof ScrapedRedditPostMappingError || error instanceof RedditProviderError
        ? error.message
        : error instanceof Error
          ? error.message
          : "The scan worker could not finish this job.";

    try {
      job = await updateJob(deps, job, { lastError: message });
    } catch {
      // Lease loss is handled by the next claim. Do not start another run.
    }

    return { jobId: job.id, status: job.status };
  }
}

export async function claimAndProcessNextScanJob(
  deps: RedditScanWorkerDeps,
): Promise<ProcessScanJobResult | null> {
  const jobIds = await listClaimableScanJobIds(deps.client, {
    now: nowDate(deps),
    limit: 10,
  });

  for (const jobId of jobIds) {
    try {
      const claimed = await claimScanJob(deps.client, {
        jobId,
        leaseOwner: deps.leaseOwner,
        leaseDurationMs: leaseMs(deps),
      });
      return processClaimedScanJob(deps, claimed);
    } catch (error) {
      if (
        error instanceof ScanJobError &&
        (error.code === "claim_rejected" || error.code === "investigation_required")
      ) {
        continue;
      }
      throw error;
    }
  }

  return null;
}

export async function runRedditScanWorkerLoop(
  deps: RedditScanWorkerDeps,
  options?: {
    pollIntervalMs?: number;
    shouldStop?: () => boolean;
  },
): Promise<void> {
  const pollIntervalMs = options?.pollIntervalMs ?? 5_000;
  const sleep = deps.sleep ?? defaultSleep;

  while (!options?.shouldStop?.()) {
    const result = await claimAndProcessNextScanJob(deps);
    if (!result) {
      const recovered = deps.recoverPendingHandoffs
        ? await deps.recoverPendingHandoffs()
        : await recoverPendingScrapedPostHandoffs(deps.client);
      const completed = await completeOwnedProcessingScanJobs(deps);
      if (recovered === 0 && completed === 0) {
        await sleep(pollIntervalMs);
      }
    }
  }
}
