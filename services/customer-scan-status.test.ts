import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/scan-jobs", () => ({
  getLatestCustomerScanJob: vi.fn(),
}));

vi.mock("@/services/sync-logs", () => ({
  getLatestScan: vi.fn(),
  inferScanStage: vi.fn(),
}));

vi.mock("@/services/gemini-qualification-queue", () => ({
  countProjectQueueRowsSince: vi.fn(),
}));

vi.mock("@/services/reddit-leads", () => ({
  countLeadsCreatedSince: vi.fn(),
}));

import { loadCustomerScanStatus } from "@/services/customer-scan-status";
import { countProjectQueueRowsSince } from "@/services/gemini-qualification-queue";
import { countLeadsCreatedSince } from "@/services/reddit-leads";
import { getLatestCustomerScanJob } from "@/services/scan-jobs";
import { getLatestScan, inferScanStage } from "@/services/sync-logs";
import { INITIAL_SCAN_FAILURE_MESSAGE } from "@/lib/scans/scan-job-retry";
import { SCAN_NEEDS_INVESTIGATION_MESSAGE } from "@/lib/scans/scan-progress";

const mockedLatestJob = vi.mocked(getLatestCustomerScanJob);
const mockedGetLatest = vi.mocked(getLatestScan);
const mockedInfer = vi.mocked(inferScanStage);
const mockedCountQueue = vi.mocked(countProjectQueueRowsSince);
const mockedCountLeads = vi.mocked(countLeadsCreatedSince);

const client = { role: "user" } as never;

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "accepted",
    scheduledFor: null,
    initiatedAt: "2026-12-24T10:20:00.000Z",
    acceptedAt: "2026-12-24T10:20:00.000Z",
    completedAt: null,
    customerMessage: null,
    createdAt: "2026-12-24T10:20:00.000Z",
    updatedAt: "2026-12-24T10:20:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedCountLeads.mockResolvedValue(0);
});

describe("loadCustomerScanStatus", () => {
  it("maps durable scraping and processing statuses without treating scrape completion as success", async () => {
    mockedLatestJob.mockResolvedValueOnce(job({ status: "persisting" }) as never);
    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toMatchObject({
      stage: "scanning",
      jobStatus: "persisting",
      scanJobId: "job-1",
      source: "scan_job",
      dashboardPath: null,
    });

    mockedLatestJob.mockResolvedValueOnce(job({ status: "processing" }) as never);
    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toMatchObject({
      stage: "scoring",
      jobStatus: "processing",
      dashboardPath: null,
    });
  });

  it("maps succeeded jobs to completed only after durable success", async () => {
    mockedLatestJob.mockResolvedValueOnce(
      job({ status: "succeeded", completedAt: "2026-12-24T10:45:00.000Z" }) as never,
    );
    mockedCountLeads.mockResolvedValueOnce(3);

    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toEqual({
      stage: "completed",
      jobStatus: "succeeded",
      scanKind: "initial",
      scanJobId: "job-1",
      syncLogId: "job-1",
      source: "scan_job",
      leadsFound: 3,
      errorMessage: null,
      dashboardPath: "/projects/project-1/dashboard",
      initiatedAt: "2026-12-24T10:20:00.000Z",
    });
  });

  it("keeps ordinary failure and needs_investigation distinct", async () => {
    mockedLatestJob.mockResolvedValueOnce(
      job({ status: "failed", customerMessage: null }) as never,
    );
    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toMatchObject({
      stage: "failed",
      errorMessage: INITIAL_SCAN_FAILURE_MESSAGE,
      dashboardPath: null,
    });

    mockedLatestJob.mockResolvedValueOnce(job({ status: "needs_investigation" }) as never);
    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toMatchObject({
      stage: "needs_investigation",
      errorMessage: SCAN_NEEDS_INVESTIGATION_MESSAGE,
      dashboardPath: null,
    });
  });

  it("falls back to historical sync_logs when no scan job exists", async () => {
    mockedLatestJob.mockResolvedValueOnce(null);
    mockedGetLatest.mockResolvedValueOnce({
      id: "sync-1",
      projectId: "project-1",
      userId: "user-1",
      status: "running",
      leadsFound: 0,
      errorMessage: null,
      startedAt: "2026-08-22T10:00:00.000Z",
      completedAt: null,
      createdAt: "2026-08-22T10:00:00.000Z",
      updatedAt: "2026-08-22T10:00:00.000Z",
    });
    mockedCountQueue.mockResolvedValueOnce(0);
    mockedInfer.mockReturnValueOnce("scanning");

    await expect(loadCustomerScanStatus(client, "user-1", "project-1")).resolves.toMatchObject({
      stage: "scanning",
      jobStatus: null,
      scanJobId: null,
      syncLogId: "sync-1",
      source: "sync_log",
    });
  });
});
