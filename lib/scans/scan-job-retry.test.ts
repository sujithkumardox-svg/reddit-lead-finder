import { describe, expect, it } from "vitest";

import {
  DAILY_SCAN_FAILURE_MESSAGE,
  DAILY_SCAN_FAILURE_TITLE,
  INITIAL_SCAN_FAILURE_MESSAGE,
  INITIAL_SCAN_FAILURE_TITLE,
  canStartAnotherActorAttempt,
  getScanJobFailureNotice,
  nextActorAttemptAt,
  nextActorAttemptDelayMs,
  scanFailureCustomerMessage,
} from "@/lib/scans/scan-job-retry";

describe("nextActorAttemptDelayMs", () => {
  it("retries an initial scan immediately", () => {
    expect(nextActorAttemptDelayMs("initial", 1)).toBe(0);
  });

  it("uses the approved daily retry delays", () => {
    expect(nextActorAttemptDelayMs("daily", 1)).toBe(0);
    expect(nextActorAttemptDelayMs("daily", 2)).toBe(10 * 60 * 1000);
    expect(nextActorAttemptDelayMs("daily", 3)).toBe(30 * 60 * 1000);
    expect(nextActorAttemptDelayMs("daily", 4)).toBe(60 * 60 * 1000);
  });
});

describe("nextActorAttemptAt", () => {
  it("stores the next retry timestamp in UTC", () => {
    const now = new Date("2026-12-24T06:00:00.000Z");
    expect(nextActorAttemptAt(now, "daily", 2)).toBe("2026-12-24T06:10:00.000Z");
    expect(nextActorAttemptAt(now, "daily", 3)).toBe("2026-12-24T06:30:00.000Z");
    expect(nextActorAttemptAt(now, "daily", 4)).toBe("2026-12-24T07:00:00.000Z");
  });
});

describe("attempt limits", () => {
  it("stops initial scans after 2 Actor attempts and daily scans after 5", () => {
    expect(canStartAnotherActorAttempt(1, 2)).toBe(true);
    expect(canStartAnotherActorAttempt(2, 2)).toBe(false);
    expect(canStartAnotherActorAttempt(4, 5)).toBe(true);
    expect(canStartAnotherActorAttempt(5, 5)).toBe(false);
  });

  it("preserves four daily retries after the original attempt", () => {
    expect(nextActorAttemptDelayMs("daily", 1)).toBe(0);
    expect(nextActorAttemptDelayMs("daily", 2)).toBe(10 * 60 * 1000);
    expect(nextActorAttemptDelayMs("daily", 3)).toBe(30 * 60 * 1000);
    expect(nextActorAttemptDelayMs("daily", 4)).toBe(60 * 60 * 1000);
    expect(canStartAnotherActorAttempt(5, 5)).toBe(false);
  });
});

describe("approved customer-facing failure notices", () => {
  it("keeps the exact initial and daily titles and messages", () => {
    expect(INITIAL_SCAN_FAILURE_TITLE).toBe("Initial scan failed");
    expect(INITIAL_SCAN_FAILURE_MESSAGE).toBe(
      "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.",
    );
    expect(DAILY_SCAN_FAILURE_TITLE).toBe("Today's scan couldn't be completed.");
    expect(DAILY_SCAN_FAILURE_MESSAGE).toBe(
      "We encountered a temporary issue while collecting new Reddit leads. We'll continue with your next scheduled scan. Your existing leads are safe.",
    );
    expect(scanFailureCustomerMessage("initial")).toBe(INITIAL_SCAN_FAILURE_MESSAGE);
    expect(scanFailureCustomerMessage("daily")).toBe(DAILY_SCAN_FAILURE_MESSAGE);
  });

  it("associates the stored message with the correct scan type", () => {
    expect(
      getScanJobFailureNotice({
        scanKind: "initial",
        status: "failed",
        customerMessage: INITIAL_SCAN_FAILURE_MESSAGE,
      }),
    ).toEqual({
      scanKind: "initial",
      title: INITIAL_SCAN_FAILURE_TITLE,
      message: INITIAL_SCAN_FAILURE_MESSAGE,
    });
    expect(
      getScanJobFailureNotice({
        scanKind: "daily",
        status: "failed",
        customerMessage: DAILY_SCAN_FAILURE_MESSAGE,
      }),
    ).toEqual({
      scanKind: "daily",
      title: DAILY_SCAN_FAILURE_TITLE,
      message: DAILY_SCAN_FAILURE_MESSAGE,
    });
    expect(
      getScanJobFailureNotice({
        scanKind: "initial",
        status: "succeeded",
        customerMessage: null,
      }),
    ).toBeNull();
  });
});
