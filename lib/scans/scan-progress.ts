import type { ScanJobKind, ScanJobStatus } from "@/types/scan-jobs";
import type { ScanProgressStage } from "@/types/sync-logs";
import {
  DAILY_SCAN_FAILURE_MESSAGE,
  INITIAL_SCAN_FAILURE_MESSAGE,
} from "@/lib/scans/scan-job-retry";

/** How often the "Finding Your Leads" popup polls scan status. */
export const SCAN_POLL_INTERVAL_MS = 2000;

/** How often the dashboard refreshes while a scan is still unfinished. */
export const DASHBOARD_SCAN_POLL_INTERVAL_MS = 5000;

/**
 * If a job stays `accepted` this long, the popup explains that the worker
 * may be unavailable. The scan itself is not marked failed.
 */
export const SCAN_WORKER_CLAIM_WAIT_MS = 2 * 60 * 1000;

/**
 * If the popup is still waiting after this long, it stops looking like an
 * indefinite spinner and tells the customer the scan may still be running.
 */
export const SCAN_POPUP_STILL_RUNNING_MS = 10 * 60 * 1000;

export const SCAN_NEEDS_INVESTIGATION_MESSAGE =
  "This scan needs a closer look before it can continue. Your existing leads are safe. Please try again later.";

export const SCAN_WORKER_UNAVAILABLE_MESSAGE =
  "The scan is queued, but it has not started yet. It may begin shortly. You can keep waiting or open the dashboard.";

export const SCAN_STILL_RUNNING_MESSAGE =
  "This scan is taking longer than expected. It may still be running in the background. You can open the dashboard and check back shortly.";

export type ScanPopupWaitState = "active" | "worker_unavailable" | "still_running";

export type CustomerScanStatusSource = "scan_job" | "sync_log";

export function getProjectDashboardPath(projectId: string): string {
  return `/projects/${projectId}/dashboard`;
}

/** Dashboard path when the scan completed successfully; otherwise null. */
export function getCompletedScanRedirect(
  projectId: string,
  stage: ScanProgressStage,
): string | null {
  return stage === "completed" ? getProjectDashboardPath(projectId) : null;
}

/**
 * Maps a durable scan-job status onto customer-visible popup stages.
 * Scraping completion is not overall success: `processing` stays in
 * "Scoring leads" until the E2E coordinator marks the job `succeeded`.
 */
export function inferScanStageFromJobStatus(
  status: ScanJobStatus | null | undefined,
): ScanProgressStage {
  if (!status) {
    return "not_started";
  }
  if (status === "succeeded") {
    return "completed";
  }
  if (status === "failed") {
    return "failed";
  }
  if (status === "needs_investigation") {
    return "needs_investigation";
  }
  if (status === "processing") {
    return "scoring";
  }
  return "scanning";
}

export function isActiveCustomerScanStage(stage: ScanProgressStage): boolean {
  return stage === "scanning" || stage === "scoring" || stage === "not_started";
}

export function isTerminalCustomerScanStage(stage: ScanProgressStage): boolean {
  return stage === "completed" || stage === "failed" || stage === "needs_investigation";
}

/**
 * User-facing progress copy. Distinguishes queued work, Reddit scraping,
 * and downstream scoring without exposing internal worker details.
 */
export function getScanProgressLabel(
  stage: ScanProgressStage,
  jobStatus?: ScanJobStatus | null,
): string {
  if (stage === "needs_investigation") {
    return "Scan needs attention";
  }
  if (stage === "scoring") {
    return "Scoring leads";
  }
  if (stage === "completed") {
    return "Scan complete";
  }
  if (stage === "failed") {
    return "Scan failed";
  }
  if (jobStatus === "accepted") {
    return "Scan queued";
  }
  if (
    jobStatus === "leased" ||
    jobStatus === "actor_running" ||
    jobStatus === "retrieving" ||
    jobStatus === "persisting"
  ) {
    return "Scanning Reddit";
  }
  return "Finding your leads";
}

export function getScanFailureMessage(
  scanKind: ScanJobKind | null | undefined,
  customerMessage: string | null | undefined,
): string {
  if (customerMessage?.trim()) {
    return customerMessage;
  }
  return scanKind === "daily" ? DAILY_SCAN_FAILURE_MESSAGE : INITIAL_SCAN_FAILURE_MESSAGE;
}

export function getScanPopupWaitState(input: {
  stage: ScanProgressStage;
  jobStatus?: ScanJobStatus | null;
  elapsedMs: number;
}): ScanPopupWaitState {
  if (!isActiveCustomerScanStage(input.stage)) {
    return "active";
  }
  if (input.elapsedMs >= SCAN_POPUP_STILL_RUNNING_MS) {
    return "still_running";
  }
  if (
    (input.jobStatus === "accepted" || input.jobStatus == null) &&
    input.stage === "scanning" &&
    input.elapsedMs >= SCAN_WORKER_CLAIM_WAIT_MS
  ) {
    return "worker_unavailable";
  }
  return "active";
}

export function getScanPopupWaitMessage(waitState: ScanPopupWaitState): string | null {
  if (waitState === "worker_unavailable") {
    return SCAN_WORKER_UNAVAILABLE_MESSAGE;
  }
  if (waitState === "still_running") {
    return SCAN_STILL_RUNNING_MESSAGE;
  }
  return null;
}

export function getDashboardScanStatusCopy(input: {
  stage: ScanProgressStage;
  jobStatus?: ScanJobStatus | null;
  errorMessage?: string | null;
  source?: "scan_job" | "sync_log" | null;
}): string {
  if (input.stage === "not_started") {
    return "No scan has started for this project yet.";
  }
  if (input.stage === "completed") {
    return "The latest scan finished successfully.";
  }
  if (input.stage === "failed" || input.stage === "needs_investigation") {
    return input.errorMessage ?? getScanProgressLabel(input.stage, input.jobStatus);
  }
  return getScanProgressLabel(input.stage, input.jobStatus);
}
