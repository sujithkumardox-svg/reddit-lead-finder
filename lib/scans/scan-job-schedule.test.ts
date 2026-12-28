import { describe, expect, it } from "vitest";

import {
  isDailyScanEligibleForNextCycle,
  isDailyScanningActive,
  latestElapsedDailySlotUtc,
  nextDailySlotUtc,
  resolveDueDailySlot,
  resolveSchedulingAnchor,
} from "@/lib/scans/scan-job-schedule";

describe("daily scanning activation", () => {
  it("stays inactive after a failed initial scan", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "failed" }]),
    ).toBe(false);
  });

  it("stays inactive while the initial scan is still processing", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "processing" }]),
    ).toBe(false);
  });

  it("stays inactive while the initial scan needs investigation", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "needs_investigation" }]),
    ).toBe(false);
  });

  it("activates only after an initial scan succeeds", () => {
    expect(
      isDailyScanningActive([{ scanKind: "initial", status: "succeeded" }]),
    ).toBe(true);
  });

  it("does not treat a succeeded daily scan as initial E2E success", () => {
    expect(
      isDailyScanningActive([{ scanKind: "daily", status: "succeeded" }]),
    ).toBe(false);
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

describe("due daily slots", () => {
  const initialSuccess = {
    scanKind: "initial" as const,
    status: "succeeded" as const,
    initiatedAt: "2026-12-24T10:20:00.000Z",
    scheduledFor: null,
  };

  it("schedules the first daily scan 24 hours after initial initiation", () => {
    expect(
      resolveDueDailySlot([initialSuccess], new Date("2026-12-25T10:20:00.000Z")),
    ).toBe("2026-12-25T10:20:00.000Z");
  });

  it("does not create a slot before 24 elapsed hours", () => {
    expect(
      resolveDueDailySlot([initialSuccess], new Date("2026-12-25T10:19:59.000Z")),
    ).toBeNull();
  });

  it("does not activate a daily slot while the initial scan is processing", () => {
    expect(
      resolveDueDailySlot(
        [
          {
            scanKind: "initial",
            status: "processing",
            initiatedAt: "2026-12-24T10:20:00.000Z",
            scheduledFor: null,
          },
        ],
        new Date("2026-12-25T10:20:00.000Z"),
      ),
    ).toBeNull();
  });

  it("does not activate a daily slot after a failed initial scan", () => {
    expect(
      resolveDueDailySlot(
        [
          {
            scanKind: "initial",
            status: "failed",
            initiatedAt: "2026-12-24T10:20:00.000Z",
            scheduledFor: null,
          },
        ],
        new Date("2026-12-25T10:20:00.000Z"),
      ),
    ).toBeNull();
  });

  it("does not activate a daily slot while the initial scan needs investigation", () => {
    expect(
      resolveDueDailySlot(
        [
          {
            scanKind: "initial",
            status: "needs_investigation",
            initiatedAt: "2026-12-24T10:20:00.000Z",
            scheduledFor: null,
          },
        ],
        new Date("2026-12-25T10:20:00.000Z"),
      ),
    ).toBeNull();
  });

  it("keeps a 24-hour UTC interval across a daylight-saving transition", () => {
    expect(nextDailySlotUtc("2026-03-07T07:20:00.000Z")).toBe("2026-03-08T07:20:00.000Z");
    expect(
      latestElapsedDailySlotUtc(
        "2026-03-07T07:20:00.000Z",
        new Date("2026-03-08T07:20:00.000Z"),
      ),
    ).toBe("2026-03-08T07:20:00.000Z");
    expect(
      Date.parse("2026-03-08T07:20:00.000Z") - Date.parse("2026-03-07T07:20:00.000Z"),
    ).toBe(24 * 60 * 60 * 1000);
  });

  it("does not catch up skipped days and only returns the latest elapsed slot", () => {
    expect(
      latestElapsedDailySlotUtc(
        "2026-12-24T10:20:00.000Z",
        new Date("2026-12-27T10:20:00.000Z"),
      ),
    ).toBe("2026-12-27T10:20:00.000Z");
    expect(
      resolveDueDailySlot([initialSuccess], new Date("2026-12-27T10:20:00.000Z")),
    ).toBe("2026-12-27T10:20:00.000Z");
  });

  it("does not create a duplicate job for a slot that already exists", () => {
    expect(
      resolveDueDailySlot(
        [
          initialSuccess,
          {
            scanKind: "daily",
            status: "failed",
            initiatedAt: "2026-12-25T10:20:00.000Z",
            scheduledFor: "2026-12-25T10:20:00.000Z",
          },
        ],
        new Date("2026-12-25T18:00:00.000Z"),
      ),
    ).toBeNull();
  });

  it("keeps the scheduled slot as the success anchor after a late worker start", () => {
    expect(
      resolveSchedulingAnchor([
        { status: "succeeded", initiatedAt: "2026-12-24T10:20:00.000Z" },
        { status: "succeeded", initiatedAt: "2026-12-25T10:20:00.000Z" },
      ]),
    ).toBe("2026-12-25T10:20:00.000Z");
  });
});
