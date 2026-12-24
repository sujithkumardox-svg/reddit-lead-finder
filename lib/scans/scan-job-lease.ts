import {
  SCAN_JOB_CLAIMABLE_STATUSES,
  SCAN_JOB_UNFINISHED_STATUSES,
  type ScanJobRow,
  type ScanJobStatus,
} from "@/types/scan-jobs";

export function isUnfinishedScanJobStatus(status: ScanJobStatus): boolean {
  return SCAN_JOB_UNFINISHED_STATUSES.includes(status);
}

export function isClaimableScanJobStatus(status: ScanJobStatus): boolean {
  return SCAN_JOB_CLAIMABLE_STATUSES.includes(status);
}

export function hasLiveLease(
  job: Pick<ScanJobRow, "leaseToken" | "leaseExpiresAt">,
  now: Date = new Date(),
): boolean {
  if (!job.leaseToken || !job.leaseExpiresAt) {
    return false;
  }
  return Date.parse(job.leaseExpiresAt) >= now.getTime();
}

/**
 * A job may be claimed only when it is in a claimable status, its
 * `next_attempt_at` has arrived, and any existing lease has expired.
 * `needs_investigation` is never claimable.
 */
export function isScanJobClaimEligible(
  job: Pick<ScanJobRow, "status" | "nextAttemptAt" | "leaseToken" | "leaseExpiresAt">,
  now: Date = new Date(),
): boolean {
  if (!isClaimableScanJobStatus(job.status)) {
    return false;
  }
  if (Date.parse(job.nextAttemptAt) > now.getTime()) {
    return false;
  }
  if (job.leaseToken && (!job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) >= now.getTime())) {
    return false;
  }
  return true;
}

export function leaseTokenMatches(
  job: Pick<ScanJobRow, "leaseToken" | "leaseExpiresAt">,
  leaseToken: string,
  now: Date = new Date(),
): boolean {
  return Boolean(leaseToken) && job.leaseToken === leaseToken && hasLiveLease(job, now);
}

/**
 * If a start request was recorded but no Run ID was saved, the job must
 * be investigated. A later worker must not start another paid Actor run.
 */
export function requiresInvestigationForUnsavedActorStart(
  job: Pick<ScanJobRow, "actorStartRequestedAt" | "apifyRunId">,
): boolean {
  return job.actorStartRequestedAt != null && job.apifyRunId == null;
}

export function canResumeKnownActorRun(
  job: Pick<ScanJobRow, "apifyRunId">,
): boolean {
  return job.apifyRunId != null && job.apifyRunId !== "";
}
