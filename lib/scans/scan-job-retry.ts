import type { ScanJobKind, ScanJobRow } from "@/types/scan-jobs";

const DAILY_RETRY_DELAYS_MS = [0, 10 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000] as const;

export const INITIAL_SCAN_FAILURE_TITLE = "Initial scan failed";
export const INITIAL_SCAN_FAILURE_MESSAGE =
  "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.";

export const DAILY_SCAN_FAILURE_TITLE = "Today's scan couldn't be completed.";
export const DAILY_SCAN_FAILURE_MESSAGE =
  "We encountered a temporary issue while collecting new Reddit leads. We'll continue with your next scheduled scan. Your existing leads are safe.";

export type ScanJobFailureNotice = {
  scanKind: ScanJobKind;
  title: string;
  message: string;
};

/**
 * Delay before the next Actor attempt after a failed attempt. `attemptCount`
 * is the number of Actor starts already used, including the attempt that
 * just failed. Timestamps derived from this delay must be stored in UTC.
 */
export function nextActorAttemptDelayMs(scanKind: ScanJobKind, attemptCount: number): number {
  if (scanKind === "initial") {
    return 0;
  }

  const delay = DAILY_RETRY_DELAYS_MS[attemptCount - 1];
  return delay ?? DAILY_RETRY_DELAYS_MS[DAILY_RETRY_DELAYS_MS.length - 1];
}

export function nextActorAttemptAt(now: Date, scanKind: ScanJobKind, attemptCount: number): string {
  return new Date(now.getTime() + nextActorAttemptDelayMs(scanKind, attemptCount)).toISOString();
}

export function scanFailureCustomerMessage(scanKind: ScanJobKind): string {
  return scanKind === "initial" ? INITIAL_SCAN_FAILURE_MESSAGE : DAILY_SCAN_FAILURE_MESSAGE;
}

export function scanFailureCustomerTitle(scanKind: ScanJobKind): string {
  return scanKind === "initial" ? INITIAL_SCAN_FAILURE_TITLE : DAILY_SCAN_FAILURE_TITLE;
}

/**
 * Integration-layer notice for a terminal scan failure. Title and message
 * stay tied to `scan_kind` so a worker restart cannot swap the wording.
 */
export function getScanJobFailureNotice(
  job: Pick<ScanJobRow, "scanKind" | "status" | "customerMessage">,
): ScanJobFailureNotice | null {
  if (job.status !== "failed") {
    return null;
  }

  return {
    scanKind: job.scanKind,
    title: scanFailureCustomerTitle(job.scanKind),
    message: job.customerMessage ?? scanFailureCustomerMessage(job.scanKind),
  };
}

export function canStartAnotherActorAttempt(attemptCount: number, maxAttempts: number): boolean {
  return attemptCount >= 0 && attemptCount < maxAttempts;
}
