import { describe, expect, it } from "vitest";

import {
  DAILY_SCAN_FAILURE_MESSAGE,
  INITIAL_SCAN_FAILURE_MESSAGE,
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

describe("scanFailureCustomerMessage", () => {
  it("returns the approved initial and daily failure sentences", () => {
    expect(scanFailureCustomerMessage("initial")).toBe(INITIAL_SCAN_FAILURE_MESSAGE);
    expect(scanFailureCustomerMessage("daily")).toBe(DAILY_SCAN_FAILURE_MESSAGE);
  });
});
