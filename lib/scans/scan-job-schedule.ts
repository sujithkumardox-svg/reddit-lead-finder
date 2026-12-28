import type { ScanJobRow } from "@/types/scan-jobs";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily scanning stays inactive until an initial scan has reached the
 * authoritative E2E success state. Apify actor success, raw-post
 * persistence, `processing`, `failed`, and `needs_investigation` do not
 * activate the daily clock.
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

/**
 * Latest elapsed 24-hour slot after the successful anchor. Skipped days
 * are not queued; only this current due slot can be created.
 */
export function latestElapsedDailySlotUtc(anchorIso: string, now: Date): string | null {
  const elapsed = now.getTime() - Date.parse(anchorIso);
  if (!Number.isFinite(elapsed) || elapsed < DAY_MS) {
    return null;
  }

  const periods = Math.floor(elapsed / DAY_MS);
  return new Date(Date.parse(anchorIso) + periods * DAY_MS).toISOString();
}

export function dailySlotAlreadyExists(
  jobs: Array<Pick<ScanJobRow, "scanKind" | "scheduledFor">>,
  slotIso: string,
): boolean {
  const slotMs = Date.parse(slotIso);
  return jobs.some(
    (job) =>
      job.scanKind === "daily" &&
      job.scheduledFor != null &&
      Date.parse(job.scheduledFor) === slotMs,
  );
}

/**
 * Returns the single due daily slot, or null when daily scanning is
 * inactive, a job is unfinished, the slot is not yet due, or that slot
 * already has a job.
 */
export function resolveDueDailySlot(
  jobs: Array<
    Pick<ScanJobRow, "scanKind" | "status" | "initiatedAt" | "scheduledFor">
  >,
  now: Date,
): string | null {
  if (!isDailyScanEligibleForNextCycle(jobs)) {
    return null;
  }

  const anchor = resolveSchedulingAnchor(jobs);
  if (!anchor) {
    return null;
  }

  const slot = latestElapsedDailySlotUtc(anchor, now);
  if (!slot || dailySlotAlreadyExists(jobs, slot)) {
    return null;
  }

  return slot;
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
