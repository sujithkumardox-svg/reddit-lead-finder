import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { isSuccessfulDatasetActorStatus } from "@/lib/reddit/providers/harsh-maur-reddit-scraper";
import { DEFAULT_SCAN_JOB_LEASE_MS } from "@/lib/scans/scan-job-config";
import { leaseTokenMatches } from "@/lib/scans/scan-job-lease";
import { scanFailureCustomerMessage } from "@/lib/scans/scan-job-retry";
import { runWithWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import {
  AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE,
  getQualificationQueueRecordForProject,
  isPhase9QueueWorkRecoverable,
} from "@/services/gemini-qualification-queue";
import { hasPersistedLeadForProject } from "@/services/reddit-leads";
import { getPhase7ProcessingRecord } from "@/services/reddit-phase7-processing";
import {
  getScanJobById,
  heartbeatScanJob,
  markScanJobNeedsInvestigation,
  ScanJobError,
  updateScanJobWithLease,
} from "@/services/scan-jobs";
import { listEligibleScrapedRedditPosts } from "@/services/scraped-reddit-posts";
import type { GeminiQualificationQueueRow } from "@/types/gemini-qualification-queue";
import type { ScanJobAttemptHistoryEntry, ScanJobRow } from "@/types/scan-jobs";

const HEARTBEAT_EVERY_MS = 30_000;

export type CompleteScanJobIfE2EReadyInput = {
  jobId: string;
  leaseToken: string;
  now?: Date;
  leaseDurationMs?: number;
  sleep?: (ms: number) => Promise<void>;
  heartbeatEveryMs?: number;
};

type DownstreamReadiness =
  | { kind: "incomplete" }
  | { kind: "ready" }
  | { kind: "failed"; lastError: string }
  | { kind: "investigation"; lastError: string };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function replaceAttemptHistory(
  job: ScanJobRow,
  finishedAt: string,
  outcome: "succeeded" | "failed",
): ScanJobAttemptHistoryEntry[] {
  const history = [...job.attemptHistory];
  const current = history[history.length - 1];
  if (!current || current.attemptNumber !== job.attemptCount) {
    history.push({
      attemptNumber: job.attemptCount,
      startedAt: job.actorStartedAt ?? job.actorStartRequestedAt ?? job.updatedAt,
      finishedAt,
      apifyRunId: job.apifyRunId,
      apifyDatasetId: job.apifyDatasetId,
      actorStatus: job.actorStatus,
      outcome,
    });
    return history;
  }

  history[history.length - 1] = {
    ...current,
    finishedAt,
    apifyRunId: job.apifyRunId,
    apifyDatasetId: job.apifyDatasetId,
    actorStatus: job.actorStatus,
    outcome,
  };
  return history;
}

function scrapeAndPersistenceAreComplete(job: ScanJobRow): boolean {
  return Boolean(
    job.apifyRunId &&
      job.apifyDatasetId &&
      isSuccessfulDatasetActorStatus(job.actorStatus),
  );
}

function isAmbiguousPhase9Failure(row: GeminiQualificationQueueRow): boolean {
  return row.status === "failed" && row.errorMessage === AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE;
}

function isPermanentPhase9Failure(
  row: GeminiQualificationQueueRow,
  now: Date,
): boolean {
  return (
    row.status === "failed" &&
    !isAmbiguousPhase9Failure(row) &&
    !isPhase9QueueWorkRecoverable(row, now)
  );
}

async function inspectEligiblePostOutcomes(
  client: SupabaseClient,
  job: ScanJobRow,
  now: Date,
  assertLeaseHeld: () => void,
): Promise<DownstreamReadiness> {
  const posts = await listEligibleScrapedRedditPosts(client, {
    projectId: job.projectId,
    userId: job.userId,
  });

  let permanentFailure = false;
  let needsInvestigation = false;

  for (const post of posts) {
    assertLeaseHeld();

    const phase7 = await getPhase7ProcessingRecord(job.projectId, post.redditItemId);
    if (!phase7 || phase7.status !== "completed" || !phase7.outcome) {
      return { kind: "incomplete" };
    }

    if (phase7.outcome === "not_a_lead") {
      continue;
    }

    if (phase7.outcome !== "lead") {
      return { kind: "incomplete" };
    }

    const queueRow = await getQualificationQueueRecordForProject(
      job.projectId,
      post.redditItemId,
    );
    if (!queueRow) {
      return { kind: "incomplete" };
    }

    if (queueRow.status === "completed") {
      if (queueRow.aiQualified == null || queueRow.aiScore == null) {
        return { kind: "incomplete" };
      }
      if (queueRow.aiQualified) {
        const persisted = await hasPersistedLeadForProject(job.projectId, post.redditItemId);
        if (!persisted) {
          return { kind: "incomplete" };
        }
      }
      continue;
    }

    if (isPhase9QueueWorkRecoverable(queueRow, now) || queueRow.status === "processing") {
      return { kind: "incomplete" };
    }

    if (isAmbiguousPhase9Failure(queueRow)) {
      needsInvestigation = true;
      continue;
    }

    if (isPermanentPhase9Failure(queueRow, now)) {
      permanentFailure = true;
      continue;
    }

    return { kind: "incomplete" };
  }

  if (needsInvestigation) {
    return {
      kind: "investigation",
      lastError:
        "Phase 9 qualification needs manual verification before this scan can finish.",
    };
  }

  if (permanentFailure) {
    return {
      kind: "failed",
      lastError:
        "Phase 9 qualification permanently failed for one or more leads after retries were exhausted.",
    };
  }

  return { kind: "ready" };
}

async function withLeaseHeartbeat<T>(
  client: SupabaseClient,
  input: CompleteScanJobIfE2EReadyInput,
  work: (assertLeaseHeld: () => void) => Promise<T>,
): Promise<T> {
  const sleep = input.sleep ?? defaultSleep;
  const heartbeatEveryMs = input.heartbeatEveryMs ?? HEARTBEAT_EVERY_MS;
  let stopped = false;
  let heartbeatError: unknown;
  let releaseWait: (() => void) | undefined;
  const stoppedWait = new Promise<void>((resolve) => {
    releaseWait = resolve;
  });

  const renewLease = async () => {
    await heartbeatScanJob(client, {
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      leaseDurationMs: input.leaseDurationMs ?? DEFAULT_SCAN_JOB_LEASE_MS,
    });
  };

  const assertLeaseHeld = () => {
    if (!heartbeatError) {
      return;
    }
    if (heartbeatError instanceof ScanJobError) {
      throw heartbeatError;
    }
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  };

  await renewLease();

  const ticker = (async () => {
    while (!stopped) {
      await Promise.race([sleep(heartbeatEveryMs), stoppedWait]);
      if (stopped) {
        return;
      }
      try {
        await renewLease();
      } catch (error) {
        heartbeatError = error;
        stopped = true;
        return;
      }
    }
  })();

  try {
    const result = await work(assertLeaseHeld);
    assertLeaseHeld();
    return result;
  } finally {
    stopped = true;
    releaseWait?.();
    await ticker;
  }
}

/**
 * Marks a processing scan job succeeded only when durable E2E conditions
 * are satisfied and the caller still owns a live lease. Repeated calls
 * after a terminal outcome are idempotent. Retryable Phase 9 failures
 * keep the job in `processing`. Exhausted Phase 9 failures move the job
 * to `failed`. Ambiguous Phase 9 failures move the job to
 * `needs_investigation` without fabricating a qualification result.
 */
export async function completeScanJobIfE2EReady(
  client: SupabaseClient,
  input: CompleteScanJobIfE2EReadyInput,
): Promise<ScanJobRow> {
  return runWithWorkerSupabaseClient(client, async () => {
    const job = await getScanJobById(client, input.jobId);
    if (!job) {
      throw new ScanJobError("The scan job could not be claimed.", "claim_rejected");
    }

    if (
      job.status === "succeeded" ||
      job.status === "failed" ||
      job.status === "needs_investigation"
    ) {
      return job;
    }

    if (job.status !== "processing") {
      return job;
    }

    const now = input.now ?? new Date();
    if (!leaseTokenMatches(job, input.leaseToken, now)) {
      throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
    }

    if (!scrapeAndPersistenceAreComplete(job)) {
      return job;
    }

    return withLeaseHeartbeat(client, input, async (assertLeaseHeld) => {
      const readiness = await inspectEligiblePostOutcomes(client, job, now, assertLeaseHeld);
      assertLeaseHeld();

      if (readiness.kind === "incomplete") {
        return job;
      }

      const finishedAt = now.toISOString();

      if (readiness.kind === "investigation") {
        return markScanJobNeedsInvestigation(client, {
          jobId: job.id,
          leaseToken: input.leaseToken,
          lastError: readiness.lastError,
        });
      }

      if (readiness.kind === "failed") {
        return updateScanJobWithLease(client, {
          jobId: job.id,
          leaseToken: input.leaseToken,
          update: {
            status: "failed",
            completedAt: finishedAt,
            lastError: readiness.lastError,
            customerMessage: job.customerMessage ?? scanFailureCustomerMessage(job.scanKind),
            attemptHistory: replaceAttemptHistory(job, finishedAt, "failed"),
          },
        });
      }

      return updateScanJobWithLease(client, {
        jobId: job.id,
        leaseToken: input.leaseToken,
        update: {
          status: "succeeded",
          completedAt: finishedAt,
          lastError: null,
          customerMessage: null,
          attemptHistory: replaceAttemptHistory(job, finishedAt, "succeeded"),
        },
      });
    });
  });
}
