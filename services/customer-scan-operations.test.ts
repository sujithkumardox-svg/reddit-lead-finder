import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/projects", () => ({
  getProjectScanData: vi.fn(),
}));

vi.mock("@/services/scan-jobs", async () => {
  const actual = await vi.importActual<typeof import("@/services/scan-jobs")>("@/services/scan-jobs");
  return {
    ...actual,
    createInitialScanJob: vi.fn(),
    listScanJobsForProject: vi.fn(),
  };
});

vi.mock("@/services/customer-scan-status", () => ({
  loadCustomerScanStatus: vi.fn(),
}));

import {
  getOwnedProjectScanStatus,
  startOwnedProjectScan,
} from "@/services/customer-scan-operations";
import { loadCustomerScanStatus } from "@/services/customer-scan-status";
import { getProjectScanData } from "@/services/projects";
import { createInitialScanJob, listScanJobsForProject } from "@/services/scan-jobs";
import type { ScanJobRow } from "@/types/scan-jobs";

const mockedGetProjectScanData = vi.mocked(getProjectScanData);
const mockedCreateInitial = vi.mocked(createInitialScanJob);
const mockedListJobs = vi.mocked(listScanJobsForProject);
const mockedLoadStatus = vi.mocked(loadCustomerScanStatus);
const serviceClient = { role: "service" } as never;
const userClient = { role: "user" } as never;

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "accepted",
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
    completedAt: null,
    attemptCount: 0,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-24T10:20:00.000Z",
    attemptHistory: [],
    apifyRunId: null,
    apifyDatasetId: null,
    actorStatus: null,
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
    updatedAt: "2026-12-24T10:20:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetProjectScanData.mockResolvedValue({
    id: "project-1",
    isActive: true,
    description: "A Reddit lead-generation tool.",
    keywords: [],
    hiddenKeywords: [],
    intentPhrases: [],
    painPhrases: [],
    competitors: [],
    subreddits: [],
  });
  mockedListJobs.mockResolvedValue([]);
  mockedCreateInitial.mockResolvedValue(job());
});

describe("startOwnedProjectScan", () => {
  it("creates a durable initial scan job without running the scan pipeline", async () => {
    const result = await startOwnedProjectScan({
      userId: "user-1",
      projectId: "project-1",
      serviceClient,
    });

    expect(result).toEqual({ ok: true, scanJobId: "job-1", syncLogId: "job-1" });
    expect(mockedCreateInitial).toHaveBeenCalledWith(serviceClient, {
      userId: "user-1",
      projectId: "project-1",
    });
  });

  it("reuses an unfinished job instead of creating a duplicate", async () => {
    mockedListJobs.mockResolvedValue([job({ id: "job-running", status: "processing" })]);

    const result = await startOwnedProjectScan({
      userId: "user-1",
      projectId: "project-1",
      serviceClient,
    });

    expect(result).toEqual({ ok: true, scanJobId: "job-running", syncLogId: "job-running" });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("reuses a needs_investigation job and does not create another initial scan", async () => {
    mockedListJobs.mockResolvedValue([job({ id: "job-investigate", status: "needs_investigation" })]);

    const result = await startOwnedProjectScan({
      userId: "user-1",
      projectId: "project-1",
      serviceClient,
    });

    expect(result).toEqual({
      ok: true,
      scanJobId: "job-investigate",
      syncLogId: "job-investigate",
    });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("reuses an already succeeded initial scan", async () => {
    mockedListJobs.mockResolvedValue([job({ id: "job-done", status: "succeeded" })]);

    const result = await startOwnedProjectScan({
      userId: "user-1",
      projectId: "project-1",
      serviceClient,
    });

    expect(result).toEqual({ ok: true, scanJobId: "job-done", syncLogId: "job-done" });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("rejects a project the authenticated user does not own", async () => {
    mockedGetProjectScanData.mockResolvedValueOnce(null);

    const result = await startOwnedProjectScan({
      userId: "user-2",
      projectId: "project-1",
      serviceClient,
    });

    expect(result).toEqual({ ok: false, error: "Project not found." });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });
});

describe("getOwnedProjectScanStatus", () => {
  it("returns the customer-visible durable status for an owned project", async () => {
    mockedLoadStatus.mockResolvedValueOnce({
      stage: "scoring",
      jobStatus: "processing",
      scanKind: "initial",
      scanJobId: "job-1",
      syncLogId: "job-1",
      source: "scan_job",
      leadsFound: 0,
      errorMessage: null,
      dashboardPath: null,
      initiatedAt: "2026-12-24T10:20:00.000Z",
    });

    const result = await getOwnedProjectScanStatus({
      userId: "user-1",
      projectId: "project-1",
      userClient,
    });

    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({ stage: "scoring", jobStatus: "processing" }),
    });
  });

  it("rejects status reads for another user's project", async () => {
    mockedGetProjectScanData.mockResolvedValueOnce(null);

    const result = await getOwnedProjectScanStatus({
      userId: "user-2",
      projectId: "project-1",
      userClient,
    });

    expect(result).toEqual({ ok: false, error: "Project not found." });
    expect(mockedLoadStatus).not.toHaveBeenCalled();
  });
});
