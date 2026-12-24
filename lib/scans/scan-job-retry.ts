import type { ScanJobKind } from "@/types/scan-jobs";

const DAILY_RETRY_DELAYS_MS = [0, 10 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000] as const;

export const INITIAL_SCAN_FAILURE_MESSAGE =
  "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.";

export const DAILY_SCAN_FAILURE_MESSAGE =
  "Today's scan couldn't be completed. We encountered a temporary issue while collecting new Reddit leads. We'll continue with your next scheduled scan. Your existing leads are safe.";

/**
 * Delay before the next Actor attempt after a failed attempt. `attemptCount`
 * is the number of Actor starts already used, including the attempt that
 * just failed.
 */
export function nextActorAttemptDelayMs(scanKind: ScanJobKind, attemptCount: number): number {
  if (scanKind === "initial") {
    return 0;
  }

  const delay = DAILY_RETRY_DELAYS_MS[attemptCount - 1];
  return delay ?? DAILY_RETRY_DELAYS_MS[DAILY_RETRY_DELAYS_MS.length - 1];
}

export function scanFailureCustomerMessage(scanKind: ScanJobKind): string {
  return scanKind === "initial" ? INITIAL_SCAN_FAILURE_MESSAGE : DAILY_SCAN_FAILURE_MESSAGE;
}
