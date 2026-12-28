import { describe, expect, it } from "vitest";

import {
  DAILY_SCAN_MAX_ATTEMPTS,
  INITIAL_SCAN_MAX_ATTEMPTS,
  ScanJobConfigError,
  assertCanStartActorAttempt,
  canStartActorAttempt,
  dailyScanJobConfig,
  initialScanJobConfig,
  resolveRedditSearchSort,
  resolveScanMaxChargeUsd,
} from "@/lib/scans/scan-job-config";

describe("scan job kind configuration", () => {
  it("uses week and two attempts for an initial scan", () => {
    expect(initialScanJobConfig()).toEqual({
      scanKind: "initial",
      searchTime: "week",
      maxAttempts: 2,
      scheduledFor: null,
    });
  });

  it("uses day and five attempts for a daily scan", () => {
    expect(dailyScanJobConfig("2026-12-24T00:00:00.000Z")).toEqual({
      scanKind: "daily",
      searchTime: "day",
      maxAttempts: 5,
      scheduledFor: "2026-12-24T00:00:00.000Z",
    });
  });

  it("requires a valid daily scheduled_for timestamp", () => {
    expect(() => dailyScanJobConfig("")).toThrow(ScanJobConfigError);
    expect(() => dailyScanJobConfig("not-a-date")).toThrow(/scheduled_for/);
  });
});

describe("attempt-count boundaries", () => {
  it("allows the original attempt and remaining retries, then refuses another start", () => {
    expect(canStartActorAttempt(0, INITIAL_SCAN_MAX_ATTEMPTS)).toBe(true);
    expect(canStartActorAttempt(1, INITIAL_SCAN_MAX_ATTEMPTS)).toBe(true);
    expect(canStartActorAttempt(2, INITIAL_SCAN_MAX_ATTEMPTS)).toBe(false);

    expect(canStartActorAttempt(4, DAILY_SCAN_MAX_ATTEMPTS)).toBe(true);
    expect(canStartActorAttempt(5, DAILY_SCAN_MAX_ATTEMPTS)).toBe(false);
  });

  it("throws once the maximum attempt count has been reached", () => {
    expect(() => assertCanStartActorAttempt(2, 2)).toThrow(/maximum number of Actor attempts/);
    expect(() => assertCanStartActorAttempt(5, 5)).toThrow(ScanJobConfigError);
  });
});

describe("configurable search sort and charge", () => {
  it("defaults search sort to relevance and accepts new", () => {
    expect(resolveRedditSearchSort(undefined)).toBe("relevance");
    expect(resolveRedditSearchSort("new")).toBe("new");
    expect(() => resolveRedditSearchSort("hot")).toThrow(ScanJobConfigError);
  });

  it("keeps max charge configurable and rejects non-positive values", () => {
    expect(resolveScanMaxChargeUsd("initial", 0.4)).toBe(0.4);
    expect(resolveScanMaxChargeUsd("daily", 0.25)).toBe(0.25);
    expect(() => resolveScanMaxChargeUsd("initial", 0)).toThrow(/greater than 0/);
  });

  it("reads initial and daily Apify budget limits from environment variables", () => {
    const originalInitial = process.env.APIFY_INITIAL_SCAN_MAX_COST_USD;
    const originalDaily = process.env.APIFY_DAILY_SCAN_MAX_COST_USD;
    process.env.APIFY_INITIAL_SCAN_MAX_COST_USD = "0.55";
    process.env.APIFY_DAILY_SCAN_MAX_COST_USD = "0.33";

    try {
      expect(resolveScanMaxChargeUsd("initial")).toBe(0.55);
      expect(resolveScanMaxChargeUsd("daily")).toBe(0.33);
    } finally {
      if (originalInitial === undefined) {
        delete process.env.APIFY_INITIAL_SCAN_MAX_COST_USD;
      } else {
        process.env.APIFY_INITIAL_SCAN_MAX_COST_USD = originalInitial;
      }
      if (originalDaily === undefined) {
        delete process.env.APIFY_DAILY_SCAN_MAX_COST_USD;
      } else {
        process.env.APIFY_DAILY_SCAN_MAX_COST_USD = originalDaily;
      }
    }
  });
});
