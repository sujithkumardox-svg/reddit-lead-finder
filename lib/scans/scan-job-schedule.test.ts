import { describe, expect, it } from "vitest";

import {
  isDailyScanEligibleForNextCycle,
  isDailyScanningActive,
  nextDailySlotUtc,
  resolveSchedulingAnchor,
} from "@/lib/scans/scan-job-schedule";

describe("daily scanning activation", () => {
  it("stays inactive after a failed initial scan", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "failed" }]),
    ).toBe(false);
  });

  it("activates only after an initial scan succeeds", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "succeeded" }]),
    ).toBe(true);
  });
});

describe("scheduling anchor", () => {
  it("preserves the previous successful anchor after a failed daily scan", () => {
    expect(
      resolveSchedulingAnchor([
        { status: "succeeded", initiatedAt: "2026-12-24T10:20:00.000Z" },
        { status: "failed", initiatedAt: "2026-12-25T10:20:00.000Z" },
      ]),
    ).toBe("2026-12-24T10:20:00.000Z");
  });

  it("uses exactly 24 elapsed UTC hours for the next daily slot", () => {
    expect(nextDailySlotUtc("2026-12-24T10:20:00.000Z")).toBe("2026-12-25T10:20:00.000Z");
  });

  it("keeps the next daily cycle eligible after a failed daily scan", () => {
    expect(
      isDailyScanEligibleForNextCycle([
        { scanKind: "initial", status: "succeeded" },
        { scanKind: "daily", status: "failed" },
      ]),
    ).toBe(true);
  });
});
