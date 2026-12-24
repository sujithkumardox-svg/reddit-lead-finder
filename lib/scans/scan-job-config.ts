import type {
  ScanJobKind,
  ScanJobSearchSort,
  ScanJobSearchTime,
} from "@/types/scan-jobs";

export const INITIAL_SCAN_SEARCH_TIME: ScanJobSearchTime = "week";
export const DAILY_SCAN_SEARCH_TIME: ScanJobSearchTime = "day";
export const INITIAL_SCAN_MAX_ATTEMPTS = 2;
export const DAILY_SCAN_MAX_ATTEMPTS = 5;
export const DEFAULT_REDDIT_SEARCH_SORT: ScanJobSearchSort = "relevance";
export const DEFAULT_INITIAL_SCAN_MAX_CHARGE_USD = 0.4;
export const DEFAULT_DAILY_SCAN_MAX_CHARGE_USD = 0.25;
export const DEFAULT_SCAN_JOB_LEASE_MS = 2 * 60 * 1000;

export type ScanJobKindConfig = {
  scanKind: ScanJobKind;
  searchTime: ScanJobSearchTime;
  maxAttempts: number;
  scheduledFor: string | null;
};

export class ScanJobConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanJobConfigError";
  }
}

export function resolveRedditSearchSort(
  value: string | undefined = process.env.REDDIT_SEARCH_SORT,
): ScanJobSearchSort {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return DEFAULT_REDDIT_SEARCH_SORT;
  }
  if (normalized === "relevance" || normalized === "new") {
    return normalized;
  }
  throw new ScanJobConfigError(
    "REDDIT_SEARCH_SORT must be 'relevance' or 'new'.",
  );
}

export function resolveScanMaxChargeUsd(
  scanKind: ScanJobKind,
  override?: number,
): number {
  if (override !== undefined) {
    return assertPositiveCharge(override);
  }

  const envName =
    scanKind === "initial"
      ? "APIFY_INITIAL_SCAN_MAX_COST_USD"
      : "APIFY_DAILY_SCAN_MAX_COST_USD";
  const raw = process.env[envName];
  if (raw == null || raw.trim() === "") {
    return scanKind === "initial"
      ? DEFAULT_INITIAL_SCAN_MAX_CHARGE_USD
      : DEFAULT_DAILY_SCAN_MAX_CHARGE_USD;
  }

  return assertPositiveCharge(Number(raw));
}

export function assertPositiveCharge(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ScanJobConfigError("max_charge_usd must be greater than 0.");
  }
  return value;
}

export function initialScanJobConfig(): ScanJobKindConfig {
  return {
    scanKind: "initial",
    searchTime: INITIAL_SCAN_SEARCH_TIME,
    maxAttempts: INITIAL_SCAN_MAX_ATTEMPTS,
    scheduledFor: null,
  };
}

export function dailyScanJobConfig(scheduledFor: string): ScanJobKindConfig {
  if (!scheduledFor || Number.isNaN(Date.parse(scheduledFor))) {
    throw new ScanJobConfigError("Daily scan jobs require a valid scheduled_for timestamp.");
  }

  return {
    scanKind: "daily",
    searchTime: DAILY_SCAN_SEARCH_TIME,
    maxAttempts: DAILY_SCAN_MAX_ATTEMPTS,
    scheduledFor,
  };
}

export function canStartActorAttempt(attemptCount: number, maxAttempts: number): boolean {
  return attemptCount >= 0 && attemptCount < maxAttempts;
}

export function assertCanStartActorAttempt(attemptCount: number, maxAttempts: number): void {
  if (!canStartActorAttempt(attemptCount, maxAttempts)) {
    throw new ScanJobConfigError(
      "The maximum number of Actor attempts has already been reached.",
    );
  }
}
