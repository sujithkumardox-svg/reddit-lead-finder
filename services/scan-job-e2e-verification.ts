import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { isSuccessfulDatasetActorStatus } from "@/lib/reddit/providers/harsh-maur-reddit-scraper";
import { runWithWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import {
  AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE,
  getQualificationQueueRecordForProject,
  isPhase9QueueWorkRecoverable,
} from "@/services/gemini-qualification-queue";
import { hasPersistedLeadForProject } from "@/services/reddit-leads";
import { getPhase7ProcessingRecord } from "@/services/reddit-phase7-processing";
import { listEligibleScrapedRedditPosts } from "@/services/scraped-reddit-posts";
import type { GeminiQualificationQueueRow } from "@/types/gemini-qualification-queue";
import type { ScanJobRow } from "@/types/scan-jobs";

export type DownstreamReadiness =
  | { kind: "incomplete" }
  | { kind: "ready" }
  | { kind: "failed"; lastError: string }
  | { kind: "investigation"; lastError: string };

export function scrapeAndPersistenceAreComplete(
  job: Pick<ScanJobRow, "apifyRunId" | "apifyDatasetId" | "actorStatus">,
): boolean {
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

/**
 * Durable Phase 7 / Phase 9 / reddit_leads completion check used by the
 * E2E coordinator and by daily-scan activation. Query errors propagate
 * so callers can fail closed.
 */
export async function inspectEligiblePostOutcomes(
  client: SupabaseClient,
  input: {
    projectId: string;
    userId: string;
    now?: Date;
    assertLeaseHeld?: () => void;
  },
): Promise<DownstreamReadiness> {
  return runWithWorkerSupabaseClient(client, async () => {
    const now = input.now ?? new Date();
    const assertLeaseHeld = input.assertLeaseHeld ?? (() => undefined);
    const posts = await listEligibleScrapedRedditPosts(client, {
      projectId: input.projectId,
      userId: input.userId,
    });

    let permanentFailure = false;
    let needsInvestigation = false;

    for (const post of posts) {
      assertLeaseHeld();

      const phase7 = await getPhase7ProcessingRecord(input.projectId, post.redditItemId);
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
        input.projectId,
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
          const persisted = await hasPersistedLeadForProject(
            input.projectId,
            post.redditItemId,
          );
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
  });
}

/**
 * Daily scanning may start only when the initial job is succeeded and the
 * same durable E2E conditions used by the coordinator currently hold.
 * Historical `succeeded` status alone is not enough.
 */
export async function initialScanHasDurableE2ESuccess(
  client: SupabaseClient,
  job: Pick<
    ScanJobRow,
    | "projectId"
    | "userId"
    | "scanKind"
    | "status"
    | "apifyRunId"
    | "apifyDatasetId"
    | "actorStatus"
  >,
  now: Date = new Date(),
): Promise<boolean> {
  if (job.scanKind !== "initial" || job.status !== "succeeded") {
    return false;
  }
  if (!scrapeAndPersistenceAreComplete(job)) {
    return false;
  }

  const readiness = await inspectEligiblePostOutcomes(client, {
    projectId: job.projectId,
    userId: job.userId,
    now,
  });
  return readiness.kind === "ready";
}
