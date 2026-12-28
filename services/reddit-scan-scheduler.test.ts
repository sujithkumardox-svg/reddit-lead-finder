import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ScanJobRow } from "@/types/scan-jobs";

const {
  createDailyScanJob,
  listScanJobsForProject,
  listSucceededInitialScanJobs,
} = vi.hoisted(() => ({
  createDailyScanJob: vi.fn(),
  listScanJobsForProject: vi.fn(),
  listSucceededInitialScanJobs: vi.fn(),
}));

vi.mock("@/services/scan-jobs", async () => {
  const actual = await vi.importActual<typeof import("@/services/scan-jobs")>("@/services/scan-jobs");
  return {
    ...actual,
    createDailyScanJob,
    listScanJobsForProject,
    listSucceededInitialScanJobs,
  };
});

vi.mock("@/services/scan-job-e2e-verification", () => ({
  initialScanHasDurableE2ESuccess: vi.fn(),
}));

import { initialScanHasDurableE2ESuccess } from "@/services/scan-job-e2e-verification";
import { ScanJobError } from "@/services/scan-jobs";
import { scheduleDueDailyScans } from "@/services/reddit-scan-scheduler";

const mockedDurableE2E = vi.mocked(initialScanHasDurableE2ESuccess);

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "succeeded",
    searchTime: "week",
    searchSort: "relevance",
    keywordTerms: [],
    intentTerms: [],
    painTerms: [],
    searchTerms: [],
    maxChargeUsd: 0.4,
    scheduledFor: null,
    initiatedAt: "2026-12-24T10:20:00.000Z",
    acceptedAt: "2026-12-24T10:20:00.000Z",
    actorStartRequestedAt: null,
    actorStartedAt: null,
    completedAt: "2026-12-24T10:45:00.000Z",
    attemptCount: 1,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-24T10:20:00.000Z",
    attemptHistory: [],
    apifyRunId: "run-1",
    apifyDatasetId: "dataset-1",
    actorStatus: "SUCCEEDED",
    datasetOffset: 0,
    datasetItemsSeen: 0,
    postsPersisted: 0,
    heldPostCount: 0,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    lastError: null,
    customerMessage: null,
    createdAt: "2026-12-24T10:20:00.000Z",
    updatedAt: "2026-12-24T10:45:00.000Z",
    ...overrides,
  };
}

function createClient(project: { id: string; user_id: string; is_active: boolean } | null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: project, error: null }),
          }),
        }),
      }),
    }),
  } as never;
}

describe("scheduleDueDailyScans", () => {
  beforeEach(() => {
    createDailyScanJob.mockReset();
    listScanJobsForProject.mockReset();
    listSucceededInitialScanJobs.mockReset();
    mockedDurableE2E.mockReset();
    mockedDurableE2E.mockResolvedValue(true);
    createDailyScanJob.mockResolvedValue(job({ scanKind: "daily", status: "accepted" }));
  });

  it("creates the first daily job 24 hours after a successful initial scan", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([job()]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).toHaveBeenCalledWith(expect.anything(), {
      userId: "user-1",
      projectId: "project-1",
      scheduledFor: "2026-12-25T10:20:00.000Z",
    });
    expect(result.createdJobs).toBe(1);
  });

  it("does not schedule daily scans when the initial scan failed", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("does not schedule daily scans while the initial scan is still processing", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([
      job({
        status: "processing",
        actorStatus: "SUCCEEDED",
        postsPersisted: 12,
        completedAt: null,
      }),
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("does not schedule daily scans while the initial scan needs investigation", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([
      job({ status: "needs_investigation", completedAt: null }),
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("does not treat Apify success or persisted posts as initial E2E success", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([]);
    listScanJobsForProject.mockResolvedValue([
      job({
        status: "processing",
        actorStatus: "SUCCEEDED",
        postsPersisted: 25,
        completedAt: null,
      }),
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("activates daily scans when a historical succeeded job has complete durable E2E state", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([job()]);
    mockedDurableE2E.mockResolvedValue(true);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(mockedDurableE2E).toHaveBeenCalled();
    expect(createDailyScanJob).toHaveBeenCalledTimes(1);
    expect(result.createdJobs).toBe(1);
  });

  it("does not activate daily scans for a historical succeeded job with incomplete E2E state", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([job()]);
    mockedDurableE2E.mockResolvedValue(false);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
    expect(mockedDurableE2E).toHaveBeenCalled();
  });

  it("does not activate daily scans when E2E verification fails", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([job()]);
    mockedDurableE2E.mockRejectedValue(new Error("qualification lookup failed"));

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
    expect(result.skippedProjects).toBe(1);
  });

  it("does not create a duplicate job when the daily slot already exists", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([
      job(),
      job({
        id: "job-2",
        scanKind: "daily",
        status: "accepted",
        searchTime: "day",
        scheduledFor: "2026-12-25T10:20:00.000Z",
        initiatedAt: "2026-12-25T10:20:00.000Z",
        maxAttempts: 5,
      }),
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("treats a duplicate-slot conflict from another scheduler as a skip", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([job()]);
    createDailyScanJob.mockRejectedValue(
      new ScanJobError("A daily scan already exists for this project and scheduled slot.", "daily_slot_exists"),
    );

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(result.createdJobs).toBe(0);
    expect(result.skippedProjects).toBe(1);
  });

  it("remains idempotent across repeated scheduler executions and restarts", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject
      .mockResolvedValueOnce([job()])
      .mockResolvedValueOnce([
        job(),
        job({
          id: "job-2",
          scanKind: "daily",
          status: "accepted",
          searchTime: "day",
          scheduledFor: "2026-12-25T10:20:00.000Z",
          initiatedAt: "2026-12-25T10:20:00.000Z",
          maxAttempts: 5,
        }),
      ]);

    const first = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });
    const second = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(first.createdJobs).toBe(1);
    expect(second.createdJobs).toBe(0);
    expect(createDailyScanJob).toHaveBeenCalledTimes(1);
  });

  it("does not schedule a daily job while an unfinished leased scan still exists", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);
    listScanJobsForProject.mockResolvedValue([
      job(),
      job({
        id: "job-2",
        scanKind: "daily",
        status: "leased",
        searchTime: "day",
        scheduledFor: "2026-12-25T10:20:00.000Z",
        initiatedAt: "2026-12-25T10:20:00.000Z",
        maxAttempts: 5,
        leaseOwner: "worker-1",
        leaseToken: "lease-1",
        leaseExpiresAt: "2026-12-25T10:22:00.000Z",
        completedAt: null,
      }),
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "user-1", is_active: true }),
      now: () => new Date("2026-12-26T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.createdJobs).toBe(0);
  });

  it("does not schedule a daily job for a project owned by another user", async () => {
    listSucceededInitialScanJobs.mockResolvedValue([
      { projectId: "project-1", userId: "user-1" },
    ]);

    const result = await scheduleDueDailyScans({
      client: createClient({ id: "project-1", user_id: "other-user", is_active: true }),
      now: () => new Date("2026-12-25T10:20:00.000Z"),
    });

    expect(createDailyScanJob).not.toHaveBeenCalled();
    expect(result.skippedProjects).toBe(1);
  });
});

describe("scheduler and worker process entry points", () => {
  it("exposes separate Railway commands for the worker and scheduler", async () => {
    const pkg = await import("../package.json");
    expect(pkg.scripts["worker:scan"]).toContain("workers/scan-worker.ts");
    expect(pkg.scripts["scheduler:scan"]).toContain("workers/scan-scheduler.ts");
    expect(pkg.scripts["worker:scan"]).not.toBe(pkg.scripts["scheduler:scan"]);
  });
});
