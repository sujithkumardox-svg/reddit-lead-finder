import type { ScanJobRow } from "@/types/scan-jobs";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily scanning stays inactive until an initial scan has succeeded.
 * A failed initial job does not activate the daily clock.
 */
export function isDailyScanningActive(
  jobs: Array<Pick<ScanJobRow, "scanKind" | "status">>,
): boolean {
  return jobs.some((job) => job.scanKind === "initial" && job.status === "succeeded");
}

/**
 * Scheduling anchor is the initiation timestamp of the latest succeeded
 * job. Failed daily scans are ignored, so they do not move the anchor.
 * Daily `initiated_at` is the scheduled slot, not the worker start time.
 */
export function resolveSchedulingAnchor(
  jobs: Array<Pick<ScanJobRow, "status" | "initiatedAt">>,
): string | null {
  const succeeded = jobs
    .filter((job) => job.status === "succeeded")
    .sort((left, right) => Date.parse(right.initiatedAt) - Date.parse(left.initiatedAt));

  return succeeded[0]?.initiatedAt ?? null;
}

export function nextDailySlotUtc(anchorIso: string): string {
  return new Date(Date.parse(anchorIso) + DAY_MS).toISOString();
}

export function isDailyScanEligibleForNextCycle(
  jobs: Array<Pick<ScanJobRow, "scanKind" | "status">>,
): boolean {
  if (!isDailyScanningActive(jobs)) {
    return false;
  }

  return !jobs.some(
    (job) => job.status !== "succeeded" && job.status !== "failed",
  );
}
