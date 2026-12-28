import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ScanJobRow } from "@/types/scan-jobs";
import type { ScrapedRedditPostRow } from "@/types/scraped-reddit-posts";
import type { Phase7ProcessingRow } from "@/types/reddit-phase7-processing";
import type { GeminiQualificationQueueRow } from "@/types/gemini-qualification-queue";

const {
  getScanJobById,
  updateScanJobWithLease,
  heartbeatScanJob,
  markScanJobNeedsInvestigation,
  listEligibleScrapedRedditPosts,
  getPhase7ProcessingRecord,
  getQualificationQueueRecordForProject,
  hasPersistedLeadForProject,
} = vi.hoisted(() => ({
  getScanJobById: vi.fn(),
  updateScanJobWithLease: vi.fn(),
  heartbeatScanJob: vi.fn(),
  markScanJobNeedsInvestigation: vi.fn(),
  listEligibleScrapedRedditPosts: vi.fn(),
  getPhase7ProcessingRecord: vi.fn(),
  getQualificationQueueRecordForProject: vi.fn(),
  hasPersistedLeadForProject: vi.fn(),
}));

vi.mock("@/services/scan-jobs", async () => {
  const actual = await vi.importActual<typeof import("@/services/scan-jobs")>("@/services/scan-jobs");
  return {
    ...actual,
    getScanJobById,
    updateScanJobWithLease,
    heartbeatScanJob,
    markScanJobNeedsInvestigation,
  };
});

vi.mock("@/services/scraped-reddit-posts", () => ({
  listEligibleScrapedRedditPosts,
}));

vi.mock("@/services/reddit-phase7-processing", () => ({
  getPhase7ProcessingRecord,
}));

vi.mock("@/services/gemini-qualification-queue", async () => {
  const actual = await vi.importActual<typeof import("@/services/gemini-qualification-queue")>(
    "@/services/gemini-qualification-queue",
  );
  return {
    ...actual,
    getQualificationQueueRecordForProject,
  };
});

vi.mock("@/services/reddit-leads", () => ({
  hasPersistedLeadForProject,
}));

vi.mock("@/lib/supabase/worker-client", () => ({
  runWithWorkerSupabaseClient: vi.fn(async (_client: unknown, fn: () => Promise<unknown>) => fn()),
}));

import { AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE } from "@/services/gemini-qualification-queue";
import { ScanJobError } from "@/services/scan-jobs";
import { completeScanJobIfE2EReady } from "@/services/scan-job-completion";

const NOW = new Date("2026-12-26T12:00:00.000Z");

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "processing",
    searchTime: "week",
    searchSort: "relevance",
    keywordTerms: [],
    intentTerms: [],
    painTerms: [],
    searchTerms: [],
    maxChargeUsd: 0.4,
    scheduledFor: null,
    initiatedAt: "2026-12-26T10:00:00.000Z",
    acceptedAt: "2026-12-26T10:00:00.000Z",
    actorStartRequestedAt: "2026-12-26T10:00:01.000Z",
    actorStartedAt: "2026-12-26T10:00:02.000Z",
    completedAt: null,
    attemptCount: 1,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-26T10:00:00.000Z",
    attemptHistory: [],
    apifyRunId: "run-1",
    apifyDatasetId: "dataset-1",
    actorStatus: "SUCCEEDED",
    datasetOffset: 1,
    datasetItemsSeen: 1,
    postsPersisted: 1,
    heldPostCount: 0,
    leaseOwner: "worker-1",
    leaseToken: "lease-1",
    leaseExpiresAt: "2026-12-26T12:02:00.000Z",
    heartbeatAt: "2026-12-26T12:00:00.000Z",
    lastError: null,
    customerMessage: null,
    createdAt: "2026-12-26T10:00:00.000Z",
    updatedAt: "2026-12-26T12:00:00.000Z",
    ...overrides,
  };
}

function post(overrides: Partial<ScrapedRedditPostRow> = {}): ScrapedRedditPostRow {
  return {
    id: "raw-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    redditPostId: "t3_abc",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    author: "user",
    authorId: "t2_user",
    url: "https://reddit.com/x",
    permalink: "https://reddit.com/x",
    score: 3,
    numComments: 1,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    processingHoldReason: null,
    firstScanJobId: "job-1",
    lastScanJobId: "job-1",
    firstSeenAt: "2026-12-26T10:00:00.000Z",
    lastSeenAt: "2026-12-26T10:00:00.000Z",
    createdAt: "2026-12-26T10:00:00.000Z",
    updatedAt: "2026-12-26T10:00:00.000Z",
    ...overrides,
  };
}

function phase7(overrides: Partial<Phase7ProcessingRow> = {}): Phase7ProcessingRow {
  return {
    id: "phase7-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    status: "completed",
    outcome: "not_a_lead",
    attemptCount: 1,
    processingStartedAt: "2026-12-26T11:00:00.000Z",
    lastError: null,
    lastErrorAt: null,
    createdAt: "2026-12-26T11:00:00.000Z",
    updatedAt: "2026-12-26T11:00:00.000Z",
    ...overrides,
  };
}

function queue(overrides: Partial<GeminiQualificationQueueRow> = {}): GeminiQualificationQueueRow {
  return {
    id: "queue-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    matchedText: "Need a tool",
    author: "user",
    authorId: "t2_user",
    permalink: "https://reddit.com/x",
    redditScore: 3,
    numComments: 1,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    matchedTerms: null,
    numericalScore: null,
    diversityBonus: null,
    finalScore: null,
    qualificationReason: null,
    status: "completed",
    processingStartedAt: null,
    attemptCount: 1,
    errorMessage: null,
    geminiCallAttemptedAt: "2026-12-26T11:10:00.000Z",
    aiQualified: false,
    aiScore: 3,
    aiMatchType: "none",
    aiLeadSummary: null,
    aiMatchReason: null,
    aiPossibleCompetitor: null,
    aiPossibleCompetitorReason: null,
    aiProvider: "google",
    aiModel: "gemini",
    createdAt: "2026-12-26T11:00:00.000Z",
    updatedAt: "2026-12-26T11:10:00.000Z",
    ...overrides,
  };
}

describe("completeScanJobIfE2EReady", () => {
  beforeEach(() => {
    getScanJobById.mockReset();
    updateScanJobWithLease.mockReset();
    heartbeatScanJob.mockReset();
    markScanJobNeedsInvestigation.mockReset();
    listEligibleScrapedRedditPosts.mockReset();
    getPhase7ProcessingRecord.mockReset();
    getQualificationQueueRecordForProject.mockReset();
    hasPersistedLeadForProject.mockReset();

    getScanJobById.mockResolvedValue(job());
    listEligibleScrapedRedditPosts.mockResolvedValue([post()]);
    getPhase7ProcessingRecord.mockResolvedValue(phase7());
    getQualificationQueueRecordForProject.mockResolvedValue(queue());
    hasPersistedLeadForProject.mockResolvedValue(true);
    heartbeatScanJob.mockImplementation(async () => job());
    markScanJobNeedsInvestigation.mockImplementation(async (_client, input) =>
      job({
        status: "needs_investigation",
        lastError: input.lastError,
        leaseToken: null,
      }),
    );
    updateScanJobWithLease.mockImplementation(async (_client, input) =>
      job({
        status: input.update.status ?? "succeeded",
        completedAt: input.update.completedAt ?? NOW.toISOString(),
        lastError: input.update.lastError ?? null,
        customerMessage: input.update.customerMessage ?? null,
      }),
    );
  });

  it("marks the scan succeeded when every E2E condition is satisfied", async () => {
    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("succeeded");
    expect(updateScanJobWithLease).toHaveBeenCalledWith(
      {} as never,
      expect.objectContaining({
        jobId: "job-1",
        leaseToken: "lease-1",
        update: expect.objectContaining({
          status: "succeeded",
          completedAt: NOW.toISOString(),
        }),
      }),
    );
  });

  it("does not succeed a job that is not in processing", async () => {
    getScanJobById.mockResolvedValue(job({ status: "persisting", completedAt: null }));

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("persisting");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
    expect(heartbeatScanJob).not.toHaveBeenCalled();
  });

  it("keeps the scan processing when a Phase 7 record is missing", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(null);

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("does not require Phase 9 work for a terminal not_a_lead outcome", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "not_a_lead" }));

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("succeeded");
    expect(getQualificationQueueRecordForProject).not.toHaveBeenCalled();
  });

  it("keeps the scan processing while Phase 7 work is unfinished", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ status: "processing", outcome: null }));

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("does not treat Phase 9 queue-row existence as completed qualification", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({ status: "failed", aiQualified: null, aiScore: null, errorMessage: "Gemini request timed out" }),
    );

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("keeps the scan processing while Phase 9 work is unfinished", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(queue({ status: "pending", aiScore: null }));

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("keeps the scan processing when a qualified lead is not durably persisted", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({ aiQualified: true, aiScore: 8 }),
    );
    hasPersistedLeadForProject.mockResolvedValue(false);

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("rejects completion when the lease token is missing or invalid", async () => {
    await expect(
      completeScanJobIfE2EReady({} as never, {
        jobId: "job-1",
        leaseToken: "other-lease",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("rejects completion when the processing lease has expired", async () => {
    getScanJobById.mockResolvedValue(job({ leaseExpiresAt: "2026-12-26T11:59:00.000Z" }));

    await expect(
      completeScanJobIfE2EReady({} as never, {
        jobId: "job-1",
        leaseToken: "lease-1",
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(ScanJobError);
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("is idempotent after the scan has already succeeded", async () => {
    getScanJobById.mockResolvedValue(
      job({ status: "succeeded", completedAt: "2026-12-26T12:00:00.000Z" }),
    );

    const first = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });
    const second = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("does not rewrite a historical succeeded job even when downstream work is incomplete", async () => {
    getScanJobById.mockResolvedValue(
      job({ status: "succeeded", completedAt: "2026-12-26T12:00:00.000Z" }),
    );
    getPhase7ProcessingRecord.mockResolvedValue(null);

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("succeeded");
    expect(result.completedAt).toBe("2026-12-26T12:00:00.000Z");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
    expect(heartbeatScanJob).not.toHaveBeenCalled();
  });

  it("does not succeed when scrape persistence never reached an accepted terminal state", async () => {
    getScanJobById.mockResolvedValue(job({ actorStatus: "FAILED" }));

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("lets only a lease-fenced update complete the job under concurrent attempts", async () => {
    updateScanJobWithLease
      .mockResolvedValueOnce(job({ status: "succeeded", completedAt: NOW.toISOString() }))
      .mockRejectedValueOnce(new ScanJobError("The scan job lease is no longer valid.", "lease_lost"));

    const first = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });
    getScanJobById.mockResolvedValue(job({ status: "succeeded", completedAt: NOW.toISOString() }));
    const second = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    expect(updateScanJobWithLease).toHaveBeenCalledTimes(1);
  });

  it("prevents concurrent coordinator executions from writing conflicting success", async () => {
    let successWrites = 0;
    updateScanJobWithLease.mockImplementation(async (_client, input) => {
      if (input.update.status === "succeeded") {
        if (successWrites >= 1) {
          throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
        }
        successWrites += 1;
      }
      return job({
        status: "succeeded",
        completedAt: input.update.completedAt ?? NOW.toISOString(),
      });
    });

    const results = await Promise.allSettled([
      completeScanJobIfE2EReady({} as never, {
        jobId: "job-1",
        leaseToken: "lease-1",
        now: NOW,
      }),
      completeScanJobIfE2EReady({} as never, {
        jobId: "job-1",
        leaseToken: "lease-1",
        now: NOW,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled.length + rejected.length).toBe(2);
    expect(successWrites).toBe(1);
    expect(fulfilled.some((result) => result.status === "fulfilled" && result.value.status === "succeeded")).toBe(
      true,
    );
  });

  it("keeps the scan processing while a Phase 9 failure is still retryable", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({
        status: "failed",
        attemptCount: 1,
        errorMessage: "Gemini request timed out",
        aiQualified: null,
        aiScore: null,
      }),
    );

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("processing");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
    expect(markScanJobNeedsInvestigation).not.toHaveBeenCalled();
  });

  it("fails the scan when Phase 9 retries are permanently exhausted", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({
        status: "failed",
        attemptCount: 3,
        errorMessage: "Gemini request timed out",
        aiQualified: null,
        aiScore: null,
      }),
    );

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("failed");
    expect(updateScanJobWithLease).toHaveBeenCalledWith(
      {} as never,
      expect.objectContaining({
        jobId: "job-1",
        leaseToken: "lease-1",
        update: expect.objectContaining({
          status: "failed",
          lastError:
            "Phase 9 qualification permanently failed for one or more leads after retries were exhausted.",
          customerMessage:
            "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.",
        }),
      }),
    );
    expect(result.status).not.toBe("succeeded");
  });

  it("does not fabricate a qualification result for an exhausted Phase 9 failure", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({
        status: "failed",
        attemptCount: 3,
        errorMessage: "Gemini request timed out",
        aiQualified: null,
        aiScore: null,
      }),
    );

    await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(hasPersistedLeadForProject).not.toHaveBeenCalled();
    expect(updateScanJobWithLease.mock.calls[0][1].update.status).toBe("failed");
  });

  it("moves ambiguous Phase 9 failures to investigation instead of treating them as exhausted", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({
        status: "failed",
        attemptCount: 1,
        errorMessage: AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE,
        aiQualified: null,
        aiScore: null,
      }),
    );

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("needs_investigation");
    expect(markScanJobNeedsInvestigation).toHaveBeenCalledWith(
      {} as never,
      expect.objectContaining({
        jobId: "job-1",
        leaseToken: "lease-1",
      }),
    );
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("renews the lease during slow completion checks", async () => {
    let releaseLookup: (() => void) | undefined;
    let releaseHeartbeatWait: (() => void) | undefined;
    getPhase7ProcessingRecord.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLookup = () => resolve(phase7());
        }),
    );

    const completePromise = completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
      sleep: () =>
        new Promise((resolve) => {
          releaseHeartbeatWait = resolve;
        }),
    });

    await vi.waitFor(() => {
      expect(releaseHeartbeatWait).toEqual(expect.any(Function));
    });
    const heartbeatsBeforeTick = heartbeatScanJob.mock.calls.length;
    releaseHeartbeatWait?.();
    await vi.waitFor(() => {
      expect(heartbeatScanJob.mock.calls.length).toBeGreaterThan(heartbeatsBeforeTick);
    });
    releaseLookup?.();
    const result = await completePromise;

    expect(result.status).toBe("succeeded");
    expect(heartbeatScanJob.mock.calls.length).toBeGreaterThan(heartbeatsBeforeTick);
  });

  it("does not write success when lease renewal fails", async () => {
    heartbeatScanJob
      .mockResolvedValueOnce(job())
      .mockRejectedValueOnce(new ScanJobError("The scan job lease is no longer valid.", "lease_lost"));

    let releaseLookup: (() => void) | undefined;
    let releaseHeartbeatWait: (() => void) | undefined;
    getPhase7ProcessingRecord.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLookup = () => resolve(phase7());
        }),
    );

    const completePromise = completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
      sleep: () =>
        new Promise((resolve) => {
          releaseHeartbeatWait = resolve;
        }),
    });

    await vi.waitFor(() => {
      expect(releaseHeartbeatWait).toEqual(expect.any(Function));
    });
    releaseHeartbeatWait?.();
    await vi.waitFor(() => {
      expect(heartbeatScanJob.mock.calls.length).toBeGreaterThan(1);
    });
    releaseLookup?.();

    await expect(completePromise).rejects.toMatchObject({ code: "lease_lost" });
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
  });

  it("is idempotent after the scan has already failed", async () => {
    getScanJobById.mockResolvedValue(
      job({ status: "failed", completedAt: "2026-12-26T12:00:00.000Z" }),
    );

    const result = await completeScanJobIfE2EReady({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: NOW,
    });

    expect(result.status).toBe("failed");
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
    expect(heartbeatScanJob).not.toHaveBeenCalled();
  });
});
