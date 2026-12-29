import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { CustomerScanStatus } from "@/lib/scans/customer-scan-status";
import {
  getCompletedScanRedirect,
  getScanFailureMessage,
  inferScanStageFromJobStatus,
  SCAN_NEEDS_INVESTIGATION_MESSAGE,
} from "@/lib/scans/scan-progress";
import { countProjectQueueRowsSince } from "@/services/gemini-qualification-queue";
import { countLeadsCreatedSince } from "@/services/reddit-leads";
import { getLatestCustomerScanJob } from "@/services/scan-jobs";
import { getLatestScan, inferScanStage } from "@/services/sync-logs";

export type { CustomerScanStatus };

/**
 * Customer-visible scan status for one owned project. Prefers the durable
 * `scan_jobs` lifecycle and falls back to historical `sync_logs` rows.
 * Reads only customer-granted scan-job columns.
 */
export async function loadCustomerScanStatus(
  client: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<CustomerScanStatus> {
  const latestJob = await getLatestCustomerScanJob(client, userId, projectId);
  if (latestJob) {
    const stage = inferScanStageFromJobStatus(latestJob.status);
    const leadsFound =
      stage === "completed"
        ? await countLeadsCreatedSince(userId, projectId, latestJob.initiatedAt)
        : 0;

    return {
      stage,
      jobStatus: latestJob.status,
      scanKind: latestJob.scanKind,
      scanJobId: latestJob.id,
      syncLogId: latestJob.syncLogId ?? latestJob.id,
      source: "scan_job",
      leadsFound,
      errorMessage:
        stage === "failed"
          ? getScanFailureMessage(latestJob.scanKind, latestJob.customerMessage)
          : stage === "needs_investigation"
            ? SCAN_NEEDS_INVESTIGATION_MESSAGE
            : null,
      dashboardPath: getCompletedScanRedirect(projectId, stage),
      initiatedAt: latestJob.initiatedAt,
    };
  }

  const latest = await getLatestScan(userId, projectId);
  let hasQueueRowsSinceStart = false;

  if (latest?.status === "running") {
    hasQueueRowsSinceStart = (await countProjectQueueRowsSince(projectId, latest.startedAt)) > 0;
  }

  const stage = inferScanStage({ latest, hasQueueRowsSinceStart });

  return {
    stage,
    jobStatus: null,
    scanKind: null,
    scanJobId: null,
    syncLogId: latest?.id ?? null,
    source: latest ? "sync_log" : null,
    leadsFound: latest?.leadsFound ?? 0,
    errorMessage: latest?.errorMessage ?? null,
    dashboardPath: getCompletedScanRedirect(projectId, stage),
    initiatedAt: latest?.startedAt ?? null,
  };
}
