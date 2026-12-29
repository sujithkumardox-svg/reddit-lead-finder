import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DurableRedditScanProvider } from "@/lib/reddit/providers/reddit-post-search-provider";
import type { ScanJobRow } from "@/types/scan-jobs";

const {
  claimScanJob,
  heartbeatScanJob,
  listClaimableScanJobIds,
  listProcessingScanJobs,
  markScanJobNeedsInvestigation,
  prepareScanJobActorRetry,
  recordActorStartRequested,
  updateScanJobWithLease,
  persistScrapedRedditPosts,
} = vi.hoisted(() => ({
  claimScanJob: vi.fn(),
  heartbeatScanJob: vi.fn(),
  listClaimableScanJobIds: vi.fn(),
  listProcessingScanJobs: vi.fn(),
  markScanJobNeedsInvestigation: vi.fn(),
  prepareScanJobActorRetry: vi.fn(),
  recordActorStartRequested: vi.fn(),
  updateScanJobWithLease: vi.fn(),
  persistScrapedRedditPosts: vi.fn(),
}));

vi.mock("@/services/scan-jobs", async () => {
  const actual = await vi.importActual<typeof import("@/services/scan-jobs")>("@/services/scan-jobs");
  return {
    ...actual,
    claimScanJob,
    heartbeatScanJob,
    listClaimableScanJobIds,
    listProcessingScanJobs,
    markScanJobNeedsInvestigation,
    prepareScanJobActorRetry,
    recordActorStartRequested,
    updateScanJobWithLease,
  };
});

vi.mock("@/services/scraped-reddit-posts", () => ({
  persistScrapedRedditPosts,
}));

vi.mock("@/services/scraped-reddit-phase7-handoff", () => ({
  handoffScanJobPostsToPhase7: vi.fn().mockResolvedValue({
    eligibleCount: 0,
    handedOffCount: 0,
  }),
  recoverPendingScrapedPostHandoffs: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/services/scan-job-completion", () => ({
  completeScanJobIfE2EReady: vi.fn(),
}));

import {
  handoffScanJobPostsToPhase7,
  recoverPendingScrapedPostHandoffs,
} from "@/services/scraped-reddit-phase7-handoff";
import { completeScanJobIfE2EReady } from "@/services/scan-job-completion";
import { ScanJobError } from "@/services/scan-jobs";
import {
  completeOwnedProcessingScanJobs,
  processClaimedScanJob,
  runRedditScanWorkerLoop,
} from "@/services/reddit-scan-worker";

const mockedHandoff = vi.mocked(handoffScanJobPostsToPhase7);
const mockedRecover = vi.mocked(recoverPendingScrapedPostHandoffs);
const mockedComplete = vi.mocked(completeScanJobIfE2EReady);

function numbered(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
}

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  const keywordTerms = numbered("keyword", 13);
  const intentTerms = numbered("intent", 6);
  const painTerms = numbered("pain", 6);
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "leased",
    searchTime: "week",
    searchSort: "relevance",
    keywordTerms,
    intentTerms,
    painTerms,
    searchTerms: [...keywordTerms, ...intentTerms, ...painTerms],
    maxChargeUsd: 0.4,
    scheduledFor: null,
    initiatedAt: "2026-12-24T06:00:00.000Z",
    acceptedAt: "2026-12-24T06:00:00.000Z",
    actorStartRequestedAt: null,
    actorStartedAt: null,
    completedAt: null,
    attemptCount: 0,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-24T06:00:00.000Z",
    attemptHistory: [],
    apifyRunId: null,
    apifyDatasetId: null,
    actorStatus: null,
    datasetOffset: 0,
    datasetItemsSeen: 0,
    postsPersisted: 0,
    heldPostCount: 0,
    leaseOwner: "worker-1",
    leaseToken: "lease-1",
    leaseExpiresAt: "2026-12-24T06:02:00.000Z",
    heartbeatAt: "2026-12-24T06:00:00.000Z",
    lastError: null,
    customerMessage: null,
    createdAt: "2026-12-24T06:00:00.000Z",
    updatedAt: "2026-12-24T06:00:00.000Z",
    ...overrides,
  };
}

function actorPost(id: string) {
  return {
    dataType: "post",
    id,
    parsedCommunityName: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    authorName: "user",
    authorId: "t2_user",
    contentUrl: "https://reddit.com/x",
    postUrl: "https://reddit.com/x",
    score: 3,
    commentsCount: 1,
    createdAt: "2026-12-22T10:00:00.000Z",
  };
}

function createProvider(overrides: Partial<DurableRedditScanProvider> = {}): DurableRedditScanProvider {
  return {
    startRun: vi.fn().mockResolvedValue({
      runId: "run-1",
      datasetId: "dataset-1",
      status: "READY",
    }),
    getRun: vi.fn().mockResolvedValue({
      runId: "run-1",
      datasetId: "dataset-1",
      status: "SUCCEEDED",
    }),
    listDatasetPage: vi.fn().mockResolvedValue({
      items: [actorPost("t3_a")],
      offset: 0,
      count: 1,
      total: 1,
    }),
    ...overrides,
  };
}

function applyUpdate(current: ScanJobRow, update: Record<string, unknown>): ScanJobRow {
  return {
    ...current,
    status: (update.status as ScanJobRow["status"]) ?? current.status,
    completedAt:
      update.completedAt === undefined ? current.completedAt : (update.completedAt as string | null),
    nextAttemptAt: (update.nextAttemptAt as string) ?? current.nextAttemptAt,
    attemptHistory:
      (update.attemptHistory as ScanJobRow["attemptHistory"]) ?? current.attemptHistory,
    apifyRunId:
      update.apifyRunId === undefined ? current.apifyRunId : (update.apifyRunId as string),
    apifyDatasetId:
      update.apifyDatasetId === undefined
        ? current.apifyDatasetId
        : (update.apifyDatasetId as string | null),
    actorStatus:
      update.actorStatus === undefined ? current.actorStatus : (update.actorStatus as string | null),
    datasetOffset: (update.datasetOffset as number) ?? current.datasetOffset,
    datasetItemsSeen: (update.datasetItemsSeen as number) ?? current.datasetItemsSeen,
    postsPersisted: (update.postsPersisted as number) ?? current.postsPersisted,
    heldPostCount: (update.heldPostCount as number) ?? current.heldPostCount,
    lastError: update.lastError === undefined ? current.lastError : (update.lastError as string | null),
    customerMessage:
      update.customerMessage === undefined
        ? current.customerMessage
        : (update.customerMessage as string | null),
  };
}

describe("processClaimedScanJob", () => {
  let current: ScanJobRow;
  let provider: DurableRedditScanProvider;

  beforeEach(() => {
    current = job();
    provider = createProvider();
    persistScrapedRedditPosts.mockReset();
    persistScrapedRedditPosts.mockResolvedValue({
      insertedCount: 1,
      duplicateCount: 0,
      heldCount: 0,
    });
    mockedHandoff.mockReset();
    mockedHandoff.mockResolvedValue({ eligibleCount: 1, handedOffCount: 1 });
    mockedComplete.mockReset();
    mockedComplete.mockImplementation(async () => current);
    recordActorStartRequested.mockReset();
    updateScanJobWithLease.mockReset();
    heartbeatScanJob.mockReset();
    markScanJobNeedsInvestigation.mockReset();
    prepareScanJobActorRetry.mockReset();

    recordActorStartRequested.mockImplementation(async () => {
      current = {
        ...current,
        actorStartRequestedAt: "2026-12-24T06:00:01.000Z",
        attemptCount: current.attemptCount + 1,
      };
      return current;
    });
    heartbeatScanJob.mockImplementation(async () => current);
    updateScanJobWithLease.mockImplementation(async (_client, { update }) => {
      current = applyUpdate(current, update);
      return current;
    });
    markScanJobNeedsInvestigation.mockImplementation(async (_client, { lastError }) => {
      current = { ...current, status: "needs_investigation", lastError, leaseToken: null };
      return current;
    });
    prepareScanJobActorRetry.mockImplementation(async () => {
      current = {
        ...current,
        status: "leased",
        actorStartRequestedAt: null,
        actorStartedAt: null,
        apifyRunId: null,
        apifyDatasetId: null,
        actorStatus: null,
      };
      return current;
    });
  });

  const deps = () => ({
    client: {} as never,
    provider,
    leaseOwner: "worker-1",
    now: () => new Date("2026-12-24T06:00:00.000Z"),
  });

  it("claims and executes an accepted initial scan job", async () => {
    current = job({ status: "accepted", attemptCount: 0, apifyRunId: null });

    const result = await processClaimedScanJob(deps(), current);

    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
  });

  it("starts one Actor run, persists IDs immediately, and stores every dataset page", async () => {
    const listDatasetPage = vi
      .fn()
      .mockResolvedValueOnce({
        items: Array.from({ length: 1000 }, (_, index) => actorPost(`t3_${index}`)),
        offset: 0,
        count: 1000,
        total: 1001,
      })
      .mockResolvedValueOnce({
        items: [actorPost("t3_last")],
        offset: 1000,
        count: 1,
        total: 1001,
      });
    provider = createProvider({ listDatasetPage });
    persistScrapedRedditPosts
      .mockResolvedValueOnce({ insertedCount: 1000, duplicateCount: 0, heldCount: 0 })
      .mockResolvedValueOnce({ insertedCount: 1, duplicateCount: 0, heldCount: 0 });

    const result = await processClaimedScanJob(deps(), current);

    expect(recordActorStartRequested).toHaveBeenCalledTimes(1);
    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(provider.startRun).toHaveBeenCalledWith({
      searchTerms: current.searchTerms,
      searchTime: "week",
      searchSort: "relevance",
      maxTotalChargeUsd: 0.4,
    });
    expect(updateScanJobWithLease.mock.calls[0][1].update).toMatchObject({
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
    });
    expect(listDatasetPage).toHaveBeenNthCalledWith(1, "dataset-1", 0, 1000);
    expect(listDatasetPage).toHaveBeenNthCalledWith(2, "dataset-1", 1000, 1000);
    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(current.postsPersisted).toBe(1001);
    expect(persistScrapedRedditPosts.mock.invocationCallOrder[0]).toBeLessThan(
      mockedHandoff.mock.invocationCallOrder[0],
    );
    expect(mockedHandoff).toHaveBeenCalledTimes(1);
    expect(mockedComplete).toHaveBeenCalledWith({} as never, {
      jobId: "job-1",
      leaseToken: "lease-1",
      now: new Date("2026-12-24T06:00:00.000Z"),
      leaseDurationMs: 120000,
      sleep: undefined,
    });
    expect(
      updateScanJobWithLease.mock.calls.some(
        (call) => call[1]?.update?.status === "succeeded",
      ),
    ).toBe(false);
  });

  it("does not mark a scan succeeded from scrape completion alone", async () => {
    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("processing");
    expect(current.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(mockedComplete).toHaveBeenCalledTimes(1);
    expect(
      updateScanJobWithLease.mock.calls.some(
        (call) => call[1]?.update?.status === "succeeded",
      ),
    ).toBe(false);
  });

  it("resumes a saved Run ID and Dataset ID without starting another paid run", async () => {
    current = job({
      status: "retrieving",
      actorStartRequestedAt: "2026-12-24T05:50:00.000Z",
      attemptCount: 1,
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
      actorStatus: "SUCCEEDED",
      datasetOffset: 1000,
      datasetItemsSeen: 1000,
      postsPersisted: 1000,
    });
    const listDatasetPage = vi.fn().mockResolvedValue({
      items: [actorPost("t3_resume")],
      offset: 1000,
      count: 1,
      total: 1001,
    });
    provider = createProvider({ listDatasetPage });

    const result = await processClaimedScanJob(deps(), current);

    expect(provider.startRun).not.toHaveBeenCalled();
    expect(recordActorStartRequested).not.toHaveBeenCalled();
    expect(provider.getRun).toHaveBeenCalledWith("run-1", { waitForFinishSecs: 20 });
    expect(listDatasetPage).toHaveBeenCalledWith("dataset-1", 1000, 1000);
    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
  });

  it("completes an ABORTED run after persisting the available dataset", async () => {
    provider = createProvider({
      getRun: vi.fn().mockResolvedValue({
        runId: "run-1",
        datasetId: "dataset-1",
        status: "ABORTED",
      }),
      listDatasetPage: vi.fn().mockResolvedValue({
        items: [],
        offset: 0,
        count: 0,
        total: 0,
      }),
    });
    persistScrapedRedditPosts.mockResolvedValue({
      insertedCount: 0,
      duplicateCount: 0,
      heldCount: 0,
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(provider.listDatasetPage).toHaveBeenCalledWith("dataset-1", 0, 1000);
  });

  it("does not start another run when dataset persistence is interrupted", async () => {
    persistScrapedRedditPosts.mockRejectedValue(new Error("database unavailable"));

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).not.toBe("succeeded");
    expect(result.status).not.toBe("processing");
    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(current.apifyRunId).toBe("run-1");
    expect(current.lastError).toMatch(/database unavailable/);
    expect(mockedHandoff).not.toHaveBeenCalled();
    expect(mockedComplete).not.toHaveBeenCalled();
  });

  it("keeps the scan in processing if Phase 7 handoff is interrupted", async () => {
    mockedHandoff.mockRejectedValue(new Error("phase 7 handoff interrupted"));

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(current.lastError).toMatch(/phase 7 handoff interrupted/);
    expect(mockedHandoff).toHaveBeenCalledTimes(1);
    expect(provider.startRun).toHaveBeenCalledTimes(1);
  });

  it("does not start another Apify run when Phase 9 qualification fails", async () => {
    mockedHandoff.mockRejectedValue(new Error("phase 9 qualification interrupted"));

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(recordActorStartRequested).toHaveBeenCalledTimes(1);
    expect(mockedComplete).toHaveBeenCalledTimes(1);
  });

  it("does not start another Apify run when a processing heartbeat loses the lease", async () => {
    current = job({
      status: "processing",
      actorStartRequestedAt: "2026-12-24T05:50:00.000Z",
      attemptCount: 1,
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
      actorStatus: "SUCCEEDED",
    });
    heartbeatScanJob.mockRejectedValue(
      new ScanJobError("The scan job lease is no longer valid.", "lease_lost"),
    );

    await expect(processClaimedScanJob(deps(), current)).rejects.toMatchObject({
      code: "lease_lost",
    });
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(recordActorStartRequested).not.toHaveBeenCalled();
    expect(mockedHandoff).not.toHaveBeenCalled();
  });

  it("retries a FAILED Actor attempt without reusing the failed Run ID", async () => {
    const startRun = vi
      .fn()
      .mockResolvedValueOnce({
        runId: "run-1",
        datasetId: "dataset-1",
        status: "READY",
      })
      .mockResolvedValueOnce({
        runId: "run-2",
        datasetId: "dataset-2",
        status: "READY",
      });
    const getRun = vi
      .fn()
      .mockResolvedValueOnce({
        runId: "run-1",
        datasetId: "dataset-1",
        status: "FAILED",
      })
      .mockResolvedValueOnce({
        runId: "run-2",
        datasetId: "dataset-2",
        status: "SUCCEEDED",
      });
    provider = createProvider({ startRun, getRun });

    const result = await processClaimedScanJob(deps(), current);

    expect(prepareScanJobActorRetry).toHaveBeenCalledTimes(1);
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(current.apifyRunId).toBe("run-2");
  });

  it("moves an unsaved Actor start to investigation instead of launching another run", async () => {
    provider = createProvider({
      startRun: vi.fn().mockRejectedValue(new Error("network down")),
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("needs_investigation");
    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(provider.getRun).not.toHaveBeenCalled();
  });

  it("stops an initial scan after 2 failed Actor attempts and stores the approved message", async () => {
    const startRun = vi
      .fn()
      .mockResolvedValueOnce({ runId: "run-1", datasetId: "dataset-1", status: "READY" })
      .mockResolvedValueOnce({ runId: "run-2", datasetId: "dataset-2", status: "READY" });
    const getRun = vi.fn().mockResolvedValue({
      runId: "run-x",
      datasetId: "dataset-x",
      status: "FAILED",
    });
    provider = createProvider({ startRun, getRun });

    const result = await processClaimedScanJob(deps(), current);

    expect(startRun).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("failed");
    expect(current.customerMessage).toBe(
      "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.",
    );
  });

  it("stops a daily scan after 5 failed Actor attempts and stores the approved message", async () => {
    current = job({
      scanKind: "daily",
      searchTime: "day",
      maxAttempts: 5,
      maxChargeUsd: 0.25,
      scheduledFor: "2026-12-24T06:00:00.000Z",
      attemptCount: 4,
      status: "leased",
    });
    const startRun = vi.fn().mockResolvedValue({
      runId: "run-5",
      datasetId: "dataset-5",
      status: "READY",
    });
    provider = createProvider({
      startRun,
      getRun: vi.fn().mockResolvedValue({
        runId: "run-5",
        datasetId: "dataset-5",
        status: "FAILED",
      }),
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(startRun).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("failed");
    expect(current.customerMessage).toBe(
      "We encountered a temporary issue while collecting new Reddit leads. We'll continue with your next scheduled scan. Your existing leads are safe.",
    );
  });

  it("schedules the second daily retry 10 minutes later in UTC", async () => {
    current = job({
      scanKind: "daily",
      searchTime: "day",
      maxAttempts: 5,
      maxChargeUsd: 0.25,
      scheduledFor: "2026-12-24T06:00:00.000Z",
    });
    const startRun = vi
      .fn()
      .mockResolvedValueOnce({ runId: "run-1", datasetId: "dataset-1", status: "READY" })
      .mockResolvedValueOnce({ runId: "run-2", datasetId: "dataset-2", status: "READY" });
    const getRun = vi.fn().mockResolvedValue({
      runId: "run-x",
      datasetId: "dataset-x",
      status: "FAILED",
    });
    provider = createProvider({ startRun, getRun });

    const result = await processClaimedScanJob(deps(), current);

    expect(startRun).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("leased");
    expect(current.nextAttemptAt).toBe("2026-12-24T06:10:00.000Z");
    expect(current.apifyRunId).toBeNull();
  });

  it("does not start another Actor run when dataset retrieval fails", async () => {
    provider = createProvider({
      listDatasetPage: vi.fn().mockRejectedValue(new Error("dataset page unavailable")),
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).not.toBe("succeeded");
    expect(result.status).not.toBe("processing");
    expect(provider.startRun).toHaveBeenCalledTimes(1);
    expect(current.apifyRunId).toBe("run-1");
    expect(prepareScanJobActorRetry).not.toHaveBeenCalled();
  });

  it("does not exceed the Actor attempt limit during recovery", async () => {
    current = job({
      attemptCount: 2,
      maxAttempts: 2,
      apifyRunId: null,
      actorStartRequestedAt: null,
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(provider.startRun).not.toHaveBeenCalled();
    expect(result.status).toBe("failed");
    expect(current.customerMessage).toBe(
      "We couldn't complete your initial scan. We're experiencing a temporary issue while scanning Reddit. Please try again later.",
    );
  });

  it("resumes a processing job from persisted posts without starting another paid run", async () => {
    current = job({
      status: "processing",
      actorStartRequestedAt: "2026-12-24T05:50:00.000Z",
      attemptCount: 1,
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
      actorStatus: "SUCCEEDED",
      datasetOffset: 1,
      datasetItemsSeen: 1,
      postsPersisted: 1,
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("processing");
    expect(current.completedAt).toBeNull();
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(recordActorStartRequested).not.toHaveBeenCalled();
    expect(provider.getRun).not.toHaveBeenCalled();
    expect(provider.listDatasetPage).not.toHaveBeenCalled();
    expect(persistScrapedRedditPosts).not.toHaveBeenCalled();
    expect(mockedHandoff).toHaveBeenCalledTimes(1);
    expect(mockedComplete).toHaveBeenCalledTimes(1);
  });

  it("completes a recovered processing job without starting another Apify run", async () => {
    current = job({
      status: "processing",
      actorStartRequestedAt: "2026-12-24T05:50:00.000Z",
      attemptCount: 1,
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
      actorStatus: "SUCCEEDED",
    });
    mockedComplete.mockImplementation(async () => {
      current = {
        ...current,
        status: "succeeded",
        completedAt: "2026-12-24T06:00:00.000Z",
      };
      return current;
    });

    const result = await processClaimedScanJob(deps(), current);

    expect(result.status).toBe("succeeded");
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(provider.getRun).not.toHaveBeenCalled();
    expect(mockedComplete).toHaveBeenCalledTimes(1);
  });

  it("maintains the processing heartbeat while downstream work is underway", async () => {
    let releaseHandoff: (() => void) | undefined;
    let releaseHeartbeatWait: (() => void) | undefined;
    mockedHandoff.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseHandoff = () => resolve({ eligibleCount: 1, handedOffCount: 1 });
        }),
    );

    const processPromise = processClaimedScanJob(
      {
        ...deps(),
        sleep: () =>
          new Promise((resolve) => {
            releaseHeartbeatWait = resolve;
          }),
      },
      current,
    );

    await vi.waitFor(() => {
      expect(releaseHeartbeatWait).toEqual(expect.any(Function));
    });
    const heartbeatsBeforeTick = heartbeatScanJob.mock.calls.length;
    releaseHeartbeatWait?.();
    await vi.waitFor(() => {
      expect(heartbeatScanJob.mock.calls.length).toBeGreaterThan(heartbeatsBeforeTick);
    });
    releaseHandoff?.();
    const result = await processPromise;

    expect(result.status).toBe("processing");
    expect(heartbeatScanJob.mock.calls.length).toBeGreaterThan(heartbeatsBeforeTick);
  });
});

describe("recovery completion", () => {
  let current: ScanJobRow;
  let provider: DurableRedditScanProvider;

  beforeEach(() => {
    current = job({
      status: "processing",
      actorStartRequestedAt: "2026-12-24T05:50:00.000Z",
      attemptCount: 1,
      apifyRunId: "run-1",
      apifyDatasetId: "dataset-1",
      actorStatus: "SUCCEEDED",
      leaseOwner: "worker-1",
      leaseToken: "lease-1",
      leaseExpiresAt: "2026-12-24T06:02:00.000Z",
    });
    provider = createProvider();
    persistScrapedRedditPosts.mockReset();
    mockedHandoff.mockReset();
    mockedHandoff.mockResolvedValue({ eligibleCount: 1, handedOffCount: 1 });
    mockedRecover.mockReset();
    mockedRecover.mockResolvedValue(1);
    mockedComplete.mockReset();
    mockedComplete.mockImplementation(async () => current);
    claimScanJob.mockReset();
    listClaimableScanJobIds.mockReset();
    listProcessingScanJobs.mockReset();
    heartbeatScanJob.mockReset();
    updateScanJobWithLease.mockReset();
    heartbeatScanJob.mockImplementation(async () => current);
    updateScanJobWithLease.mockImplementation(async (_client, { update }) => {
      current = applyUpdate(current, update);
      return current;
    });
  });

  const deps = () => ({
    client: {} as never,
    provider,
    leaseOwner: "worker-1",
    now: () => new Date("2026-12-24T06:00:00.000Z"),
  });

  it("invokes the completion coordinator after drain finishes downstream work", async () => {
    listProcessingScanJobs.mockResolvedValue([current]);
    mockedComplete.mockImplementation(async () => {
      current = {
        ...current,
        status: "succeeded",
        completedAt: "2026-12-24T06:00:00.000Z",
      };
      return current;
    });

    const completed = await completeOwnedProcessingScanJobs(deps());

    expect(completed).toBe(1);
    expect(mockedComplete).toHaveBeenCalledTimes(1);
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(provider.getRun).not.toHaveBeenCalled();
  });

  it("lets the worker loop recover downstream work and complete the scan without a new Apify run", async () => {
    listClaimableScanJobIds.mockResolvedValue([]);
    listProcessingScanJobs.mockResolvedValue([current]);
    mockedComplete.mockImplementation(async () => {
      current = {
        ...current,
        status: "succeeded",
        completedAt: "2026-12-24T06:00:00.000Z",
      };
      return current;
    });

    let loops = 0;
    await runRedditScanWorkerLoop(deps(), {
      pollIntervalMs: 1,
      shouldStop: () => {
        loops += 1;
        return loops > 1;
      },
    });

    expect(mockedRecover).toHaveBeenCalledTimes(1);
    expect(mockedComplete).toHaveBeenCalledTimes(1);
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(current.status).toBe("succeeded");
  });

  it("does not complete a processing job whose live lease belongs to another worker", async () => {
    current = {
      ...current,
      leaseOwner: "worker-2",
    };
    listProcessingScanJobs.mockResolvedValue([current]);

    const completed = await completeOwnedProcessingScanJobs(deps());

    expect(completed).toBe(0);
    expect(mockedComplete).not.toHaveBeenCalled();
    expect(claimScanJob).not.toHaveBeenCalled();
    expect(provider.startRun).not.toHaveBeenCalled();
  });

  it("reclaims an expired processing lease and completes without starting Apify", async () => {
    current = {
      ...current,
      leaseExpiresAt: "2026-12-24T05:59:00.000Z",
    };
    listProcessingScanJobs.mockResolvedValue([current]);
    claimScanJob.mockImplementation(async () => current);
    mockedComplete.mockImplementation(async () => {
      current = {
        ...current,
        status: "succeeded",
        completedAt: "2026-12-24T06:00:00.000Z",
      };
      return current;
    });

    const completed = await completeOwnedProcessingScanJobs(deps());

    expect(claimScanJob).toHaveBeenCalledTimes(1);
    expect(completed).toBe(1);
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(mockedHandoff).toHaveBeenCalledTimes(1);
    expect(mockedComplete).toHaveBeenCalled();
  });

  it("recovers historical downstream work without rewriting scan jobs or starting Apify", async () => {
    listClaimableScanJobIds.mockResolvedValue([]);
    listProcessingScanJobs.mockResolvedValue([]);
    mockedRecover.mockResolvedValue(1);

    let loops = 0;
    await runRedditScanWorkerLoop(deps(), {
      pollIntervalMs: 1,
      shouldStop: () => {
        loops += 1;
        return loops > 1;
      },
    });

    expect(mockedRecover).toHaveBeenCalledTimes(1);
    expect(provider.startRun).not.toHaveBeenCalled();
    expect(updateScanJobWithLease).not.toHaveBeenCalled();
    expect(mockedComplete).not.toHaveBeenCalled();
  });
});
