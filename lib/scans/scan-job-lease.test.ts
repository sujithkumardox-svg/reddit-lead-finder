import { describe, expect, it } from "vitest";

import {
  isClaimableScanJobStatus,
  isScanJobClaimEligible,
  isUnfinishedScanJobStatus,
  leaseTokenMatches,
  requiresInvestigationForUnsavedActorStart,
} from "@/lib/scans/scan-job-lease";
import {
  SCAN_JOB_CLAIMABLE_STATUSES,
  SCAN_JOB_TERMINAL_STATUSES,
  SCAN_JOB_UNFINISHED_STATUSES,
  type ScanJobRow,
  type ScanJobStatus,
} from "@/types/scan-jobs";

const EXISTING_SCAN_JOB_STATUSES: readonly ScanJobStatus[] = [
  "accepted",
  "leased",
  "actor_running",
  "retrieving",
  "persisting",
  "succeeded",
  "failed",
  "needs_investigation",
];

const NOW = new Date("2026-12-23T12:00:00.000Z");

function job(overrides: Partial<ScanJobRow> = {}): Pick<
  ScanJobRow,
  | "status"
  | "nextAttemptAt"
  | "leaseToken"
  | "leaseExpiresAt"
  | "actorStartRequestedAt"
  | "apifyRunId"
> {
  return {
    status: "accepted",
    nextAttemptAt: "2026-12-23T11:00:00.000Z",
    leaseToken: null,
    leaseExpiresAt: null,
    actorStartRequestedAt: null,
    apifyRunId: null,
    ...overrides,
  };
}

describe("atomic claim eligibility", () => {
  it("allows an accepted job whose next attempt time has arrived and that has no live lease", () => {
    expect(isScanJobClaimEligible(job(), NOW)).toBe(true);
  });

  it("rejects a job whose next_attempt_at is still in the future", () => {
    expect(
      isScanJobClaimEligible(job({ nextAttemptAt: "2026-12-23T12:00:01.000Z" }), NOW),
    ).toBe(false);
  });

  it("rejects a job with a live lease", () => {
    expect(
      isScanJobClaimEligible(
        job({
          status: "leased",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-23T12:01:00.000Z",
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("allows expired-lease recovery", () => {
    expect(
      isScanJobClaimEligible(
        job({
          status: "actor_running",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-23T11:59:59.000Z",
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it("does not claim succeeded, failed, or needs_investigation jobs", () => {
    expect(isScanJobClaimEligible(job({ status: "succeeded" }), NOW)).toBe(false);
    expect(isScanJobClaimEligible(job({ status: "failed" }), NOW)).toBe(false);
    expect(isScanJobClaimEligible(job({ status: "needs_investigation" }), NOW)).toBe(false);
  });

  it("allows an expired processing job to be claimed", () => {
    expect(
      isScanJobClaimEligible(
        job({
          status: "processing",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-23T11:59:59.000Z",
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it("does not claim a processing job that still has a live lease", () => {
    expect(
      isScanJobClaimEligible(
        job({
          status: "processing",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-23T12:01:00.000Z",
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("does not reclaim a delayed retry before next_attempt_at", () => {
    expect(
      isScanJobClaimEligible(
        job({
          status: "leased",
          nextAttemptAt: "2026-12-23T12:10:00.000Z",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-23T11:59:00.000Z",
        }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("lease-token fencing", () => {
  it("accepts only the current unexpired lease token", () => {
    const leased = job({
      leaseToken: "current-token",
      leaseExpiresAt: "2026-12-23T12:02:00.000Z",
    });

    expect(leaseTokenMatches(leased, "current-token", NOW)).toBe(true);
    expect(leaseTokenMatches(leased, "stale-token", NOW)).toBe(false);
  });

  it("rejects a matching token after the lease has expired", () => {
    expect(
      leaseTokenMatches(
        job({
          leaseToken: "current-token",
          leaseExpiresAt: "2026-12-23T11:59:00.000Z",
        }),
        "current-token",
        NOW,
      ),
    ).toBe(false);
  });
});

describe("scan-job status definitions", () => {
  it("accepts processing and every previously accepted status", () => {
    const accepted = new Set<ScanJobStatus>([
      ...SCAN_JOB_UNFINISHED_STATUSES,
      ...SCAN_JOB_TERMINAL_STATUSES,
    ]);

    expect(accepted.has("processing")).toBe(true);
    for (const status of EXISTING_SCAN_JOB_STATUSES) {
      expect(accepted.has(status)).toBe(true);
    }
  });

  it("treats processing as unfinished and claimable, and keeps succeeded terminal", () => {
    expect(isUnfinishedScanJobStatus("processing")).toBe(true);
    expect(isClaimableScanJobStatus("processing")).toBe(true);
    expect(SCAN_JOB_CLAIMABLE_STATUSES).toContain("processing");
    expect(SCAN_JOB_TERMINAL_STATUSES).toEqual(["succeeded", "failed"]);
    expect(isUnfinishedScanJobStatus("succeeded")).toBe(false);
    expect(isClaimableScanJobStatus("succeeded")).toBe(false);
  });
});

describe("unsaved Actor start recovery", () => {
  it("requires investigation when a start was recorded without a saved Run ID", () => {
    expect(
      requiresInvestigationForUnsavedActorStart(
        job({
          actorStartRequestedAt: "2026-12-23T11:50:00.000Z",
          apifyRunId: null,
        }),
      ),
    ).toBe(true);
  });

  it("does not require investigation when a Run ID was saved", () => {
    expect(
      requiresInvestigationForUnsavedActorStart(
        job({
          actorStartRequestedAt: "2026-12-23T11:50:00.000Z",
          apifyRunId: "run-1",
        }),
      ),
    ).toBe(false);
  });
});
